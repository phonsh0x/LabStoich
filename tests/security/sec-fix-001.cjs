const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
let pw;
try { pw = require('playwright'); }
catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }
const out = 'test-results/sec-fix-001';
const invoke = (page, method, argument) => page.evaluate(async ({ method, argument }) => (await import('/tests/security/sec-fix-001-browser.ts'))[method](argument), { method, argument });
const ready = page => page.waitForFunction(() => !document.querySelector('.app-shell').inert);
function nativeAssertions(rows) {
  for (const r of rows) {
    const normal = ['normal', 'legacy', 'legacy-null', 'missing-marker'].includes(r.kind);
    const transient = ['read-fail', 'write-first', 'write-partial', 'readback-fail', 'delete-throw', 'delete-abort'].includes(r.kind);
    assert.deepEqual(r.first.inventory, r.before.inventory, r.kind);
    assert.deepEqual(r.first.drafts.current, r.before.drafts.current, r.kind);
    assert.deepEqual(r.first.drafts['before-restore'], r.before.drafts['before-restore'], r.kind);
    if (normal) {
      assert.deepEqual(r.errors, [null]); assert.equal(r.first.drafts['restore-pending'], null);
      if (r.kind === 'missing-marker') assert.deepEqual(r.firstCalls, []);
      else assert.equal(r.firstLocal['labstoich.reaction.recovery.v1'], r.expected.marker.journalText);
      if (r.kind === 'legacy-null') assert.equal(r.firstLocal['labstoich.dsh.ui.layout.v1'], r.expected.local.layout);
      if (r.kind === 'legacy' || r.kind === 'legacy-null') assert.equal(r.firstLocal['labstoich.ui.preferences.v1'], r.expected.local.preferences);
    } else {
      assert.ok(r.errors.every(error => /恢复异常/.test(error)), r.kind);
      assert.deepEqual(r.first.drafts['restore-pending'], r.before.drafts['restore-pending'], r.kind);
      assert.equal(r.first.drafts.markerPresent, true, r.kind);
      assert.match(r.inventoryWriteError, /完整恢复尚待同步/, r.kind);
      const mayWriteValid = ['write-first', 'write-partial', 'readback-fail', 'delete-throw', 'delete-abort', 'persistent-write'].includes(r.kind);
      if (!mayWriteValid) {
        assert.equal(r.firstCalls.some(call => call.startsWith('set:')), false, r.kind);
        assert.deepEqual(r.firstLocal, { 'labstoich.reaction.recovery.v1': r.expected.local.journal,
          'labstoich.dsh.ui.layout.v1': r.expected.local.layout, 'labstoich.ui.preferences.v1': r.expected.local.preferences });
      }
      if (transient) {
        assert.equal(r.retry, null, r.kind); assert.equal(r.afterRetry.drafts['restore-pending'], null, r.kind);
        assert.equal(r.finalLocal['labstoich.reaction.recovery.v1'], r.expected.marker.journalText);
        assert.equal(r.finalLocal['labstoich.dsh.ui.layout.v1'], r.expected.marker.layoutText);
        assert.equal(r.finalLocal['labstoich.ui.preferences.v1'], r.expected.marker.preferencesText);
      }
      if (r.kind.startsWith('persistent')) assert.equal(r.errors.length, 3);
    }
    assert.deepEqual(r.afterRetry.inventory, r.before.inventory, r.kind);
  }
}
async function uiCase(browser, url, kind, report) {
  const context = await browser.newContext();
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === url) return route.continue();
    report.external.push(route.request().url()); return route.abort();
  });
  try {
    const page = await context.newPage(); page.setDefaultTimeout(10000);
    let navigations = 0;
    page.on('framenavigated', frame => { if (frame === page.mainFrame()) navigations++; });
    page.on('pageerror', error => report.errors.push(String(error)));
    await page.goto(url); await ready(page);
    const seeded = await invoke(page, 'seedBootCase', kind);
    await context.addInitScript(fault => {
      globalThis.__sf = { markerReads: 0, writes: 0 };
      const get = IDBObjectStore.prototype.get, set = Storage.prototype.setItem;
      IDBObjectStore.prototype.get = function (key) {
        if (this.name === 'drafts' && key === 'restore-pending') globalThis.__sf.markerReads++;
        return get.call(this, key);
      };
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith('labstoich.')) globalThis.__sf.writes++;
        if (fault === 'persistent-write' && key === 'labstoich.ui.preferences.v1') throw new DOMException('synthetic persistent quota', 'QuotaExceededError');
        return set.call(this, key, value);
      };
    }, kind);
    await page.clock.install();
    await page.reload(); await ready(page);
    if (kind === 'normal') {
      await page.locator('#save-status[data-state=saved]').waitFor();
      assert.equal(await page.locator('#reaction-name').inputValue(), '合成标记恢复');
      assert.equal(await page.locator('tr[data-row=r1] td[data-col=mmol] .q-value').innerText(), '2.000');
      let state = await invoke(page, 'readState');
      assert.equal(state.drafts['restore-pending'], null);
      assert.equal(state.local.layout, seeded.fixture.marker.layoutText); assert.equal(state.local.preferences, seeded.fixture.marker.preferencesText);
      assert.deepEqual(state.inventory, seeded.before.inventory);
      await page.reload(); await ready(page); await page.locator('#save-status[data-state=saved]').waitFor();
      const repeated = await invoke(page, 'readState'); assert.deepEqual(repeated, state);
      return { kind, markerCleared: true, repeatedStartupStable: true, recalculatedMmol: '2.000' };
    }
    await page.locator('#save-status[data-state=failed]').waitFor();
    assert.match(await page.locator('#save-status').innerText(), /恢复异常.*恢复标记已保留.*自动写入已停止/);
    const state = await invoke(page, 'readState');
    assert.deepEqual(state.drafts, seeded.before.drafts); assert.deepEqual(state.inventory, seeded.before.inventory);
    if (kind.startsWith('ui-bad')) assert.deepEqual(state.local, seeded.before.local);
    const count = await page.evaluate(() => globalThis.__sf.markerReads);
    const navigationCount = navigations;
    await page.clock.runFor(10000);
    assert.equal(await page.evaluate(() => globalThis.__sf.markerReads), count, '禁止自动恢复循环');
    assert.equal(navigations, navigationCount, '禁止自动刷新循环');
    await page.locator('#reaction-name').fill('合成失败后不应保存');
    const blocked = await invoke(page, 'blockedWrites');
    assert.equal(blocked.errors.length, 3);
    assert.match(blocked.errors[0], /上次恢复尚待同步/);
    assert.match(blocked.errors[1], /完整恢复尚待同步/);
    assert.match(blocked.errors[2], /上次恢复尚待同步/);
    assert.deepEqual(blocked.after, blocked.before, '草稿/库存/完整恢复和配置写入全部阻止');
    await page.reload(); await ready(page); await page.locator('#save-status[data-state=failed]').waitFor();
    const afterRestart = await invoke(page, 'readState'); assert.deepEqual(afterRestart, state);
    const afterCount = await page.evaluate(() => globalThis.__sf.markerReads);
    const restartedNavigations = navigations;
    await page.clock.runFor(10000); assert.equal(await page.evaluate(() => globalThis.__sf.markerReads), afterCount);
    assert.equal(navigations, restartedNavigations, '重复启动失败后不得自动刷新');
    return { kind, warning: await page.locator('#save-status').innerText(), markerRetained: true, blockedWrites: blocked.errors,
      inventoryUnchanged: true, repeatedFailureStable: true, noAutomaticRetry: true };
  } finally { await context.close(); }
}
(async () => {
  await fs.mkdir(out, { recursive: true });
  const vite = await import('vite'); const server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen(); const reports = [];
  try {
    const url = 'http://127.0.0.1:' + server.httpServer.address().port;
    for (const channel of ['chrome', 'msedge']) {
      const browser = await pw.chromium.launch({ channel, headless: true });
      const report = { channel, version: browser.version(), errors: [], external: [] }; reports.push(report);
      try {
        const context = await browser.newContext();
        try {
          const page = await context.newPage(); await page.goto(url); await ready(page);
          report.native = await invoke(page, 'nativeCases'); nativeAssertions(report.native);
        } finally { await context.close(); }
        report.ui = [];
        for (const kind of ['normal', 'ui-bad', 'ui-bad-missing', 'persistent-write']) report.ui.push(await uiCase(browser, url, kind, report));
        assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []);
        console.log(JSON.stringify({ channel, version: report.version, nativeCases: report.native.length, ui: report.ui }));
      } finally { await browser.close(); }
    }
    await fs.writeFile(out + '/after.json', JSON.stringify({ syntheticOnly: true, reports }, null, 2));
  } catch (error) { await fs.writeFile(out + '/failure-' + Date.now() + '.json', JSON.stringify({ error: String(error), reports }, null, 2)); throw error; }
  finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
