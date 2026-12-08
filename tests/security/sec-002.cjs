/* 对抗样本仅在临时context/随机Origin/合成专用库；不连接用户浏览器。 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
let pw;
try { pw = require('playwright'); }
catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }
const out = 'test-results/sec-002';
const payloads = ['"><img src=x onerror=globalThis.__sec002=1>', '<svg onload=globalThis.__sec002=2>',
  '&quot; autofocus onfocus=globalThis.__sec002=3 x="', 'javascript:globalThis.__sec002=4', '</textarea><img src=x onerror=globalThis.__sec002=5>'];
const invoke = (page, method, argument) => page.evaluate(async ({ method, argument }) => (await import('/tests/security/browser.ts'))[method](argument), { method, argument });
const ready = page => page.waitForFunction(() => !document.querySelector('.app-shell').inert);
const cleanDom = async page => {
  assert.equal(await page.evaluate(() => globalThis.__sec002 || 0), 0);
  assert.equal(await page.locator('.app-shell [onerror],.app-shell [onload],.app-shell [autofocus],.app-shell img[src=x]').count(), 0);
};
async function contextFor(browser, url, report) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  await context.route('**/*', route => {
    const requestUrl = route.request().url();
    if (!/^https?:/.test(requestUrl) || new URL(requestUrl).origin === url) return route.continue();
    report.external.push(requestUrl); return route.abort();
  });
  context.on('page', page => {
    page.setDefaultTimeout(10000);
    page.on('pageerror', error => report.errors.push(String(error)));
    page.on('request', request => { if (/\/x(?:\?|$)/.test(request.url())) report.injectionRequests.push(request.url()); });
  });
  return context;
}
async function adversarial(browser, url, report) {
  const context = await contextFor(browser, url, report);
  try {
    const page = await context.newPage(); await page.goto(url); await ready(page);
    const markers = await invoke(page, 'recoveryMarkerCases');
    for (const result of markers) {
      assert.equal(result.inventoryUnchanged, true);
      if (result.kind === 'bad-journal') { assert.ok(result.error); assert.ok(result.pendingAfterFirst); assert.deepEqual(result.firstWrites, {}); }
      if (result.kind === 'partial-write') {
        assert.match(result.error, /QuotaExceededError/); assert.ok(result.pendingAfterFirst); assert.equal(result.pendingAfterRetry, null);
        assert.equal(result.finalWrites[result.journalKey], result.expected.journal);
        assert.equal(result.finalWrites['sec-layout'], result.expected.layout); assert.equal(result.finalWrites['sec-preferences'], result.expected.preferences);
      }
      if (result.kind === 'bad-config') {
        // 保留SEC-002原始攻击样本，SEC-FIX-001要求拒绝且完整保全，不能再写无效配置。
        assert.match(result.error, /恢复异常/); assert.ok(result.pendingAfterFirst);
        assert.deepEqual(result.firstWrites, {});
      }
    }
    for (const payload of payloads) {
      const json = await invoke(page, 'maliciousReactionBackup', payload);
      await page.locator('#backup-file').setInputFiles({ name: 'synthetic-xss.json', mimeType: 'application/json', buffer: Buffer.from(json) });
      await page.locator('#backup-preview').waitFor();
      await cleanDom(page);
      await page.locator('#backup-confirm').click(); await page.locator('#backup-preview').waitFor({ state: 'hidden' });
      await page.locator('#save-status[data-state=saved]').waitFor();
      for (const field of ['name', 'cas', 'bottle', 'note']) assert.equal(await page.locator('tr[data-row=r1] input[data-field=' + field + ']').inputValue(), payload);
      await cleanDom(page);
    }
    await invoke(page, 'seedMaliciousInventory', payloads[0]);
    await page.locator('#inventory-single-mode').click();
    await page.locator('[data-action=refresh-search]').click();
    await page.locator('#search-results .search-item').waitFor();
    assert.match(await page.locator('#search-results').innerText(), /<img src=x/);
    await page.locator('#search-results [data-add-entry]').click(); await cleanDom(page);
    await page.locator('#btn-query-locations').click();
    await page.locator('.locator-bottle').first().waitFor(); await page.locator('.locator-bottle').first().locator('summary').click();
    await page.locator('.locator-bottle').first().getByText('库存来源', { exact: true }).waitFor(); await cleanDom(page);
    const csvCell = value => '"' + value.replaceAll('"', '""') + '"';
    await page.locator('#toolbox-menu > summary').click();
    await page.locator('#btn-import').click();
    const dialog = page.locator('#import-root [role=dialog]');
    await dialog.locator('[data-action=switch-detailed]').click();
    const csv = '名称,CAS,位置,备注\n' + [payloads[0], payloads[1], payloads[2], payloads[4]].map(csvCell).join(',');
    await dialog.locator('#wizard-file').setInputFiles({ name: payloads[0] + '.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    await dialog.getByText(/解析完成/).waitFor(); await cleanDom(page);
    for (let i = 0; i < 3; i++) { await dialog.locator('[data-action=next]').click(); await cleanDom(page); }
    await dialog.locator('.preview-row').waitFor(); await dialog.locator('[data-expand]').click();
    assert.match(await dialog.locator('.preview-detail').innerText(), /<img src=x/); await cleanDom(page);
    report.markers = markers;
    report.checks.push('5类载荷经真实v1恢复、表格/详情/异常和原文保持安全；库存单项/批量/来源及真实CSV文件名/CAS/位置/备注预览无执行');
    return await invoke(page, 'fullBackupText');
  } finally { await context.close(); }
}
async function productionGate(browser, url, json, report) {
  const context = await contextFor(browser, url, report);
  try {
    await context.addInitScript(expectedOrigin => {
      if (location.origin !== expectedOrigin) return; // about:blank没有可写的同源存储。
      localStorage.setItem('import-ui-test', 'true'); localStorage.setItem('canWrite', 'true');
    }, url);
    const page = await context.newPage(); await page.goto(url + '/?mode=import-ui-test&canWrite=true'); await ready(page);
    await page.locator('#backup-file').setInputFiles({ name: 'synthetic-full.json', mimeType: 'application/json', buffer: Buffer.from(json) });
    await page.locator('#backup-preview').waitFor();
    assert.match(await page.locator('#backup-preview').innerText(), /当前地址仅可预览.*127\.0\.0\.1:4173/);
    assert.equal(await page.locator('#backup-confirm').isDisabled(), true); await page.locator('#backup-cancel').click();
    await page.locator('#toolbox-menu > summary').click();
    await page.locator('#btn-import').click(); const dialog = page.locator('#import-root [role=dialog]');
    await dialog.locator('[data-action=switch-detailed]').click();
    await dialog.locator('#wizard-file').setInputFiles({ name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from('名称,瓶号\n合成生产门禁,0001') });
    await dialog.getByText(/解析完成/).waitFor();
    for (let i = 0; i < 3; i++) await dialog.locator('[data-action=next]').click();
    await dialog.locator('.preview-row').waitFor(); await dialog.locator('[data-action=batch-unlinked]').click();
    await dialog.locator('[data-action=next]').click(); await dialog.getByText('核对待提交计划').waitFor();
    assert.equal(await dialog.locator('[data-action=commit]').isDisabled(), true);
    const counts = await page.evaluate(async () => {
      const names = (await indexedDB.databases()).map(db => db.name);
      const request = indexedDB.open('labstoich-reactions');
      const db = await new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error); });
      try { return await new Promise((resolve, reject) => {
        const tx = db.transaction('inventoryItems'), count = tx.objectStore('inventoryItems').count();
        tx.oncomplete = () => resolve({ names, bottles: count.result }); tx.onabort = () => reject(tx.error);
      }); } finally { db.close(); }
    });
    assert.equal(counts.bottles, 0); assert.equal(counts.names.includes('labstoich-import-ui-test-v2'), false);
    report.production = { mode: 'production build --mode import-ui-test', queryAndStorageBypassRejected: true, ...counts };
  } finally { await context.close(); }
}
(async () => {
  await fs.mkdir(out, { recursive: true });
  const vite = await import('vite');
  const dev = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await dev.listen();
  let production; const reports = []; let timer;
  try {
    // Vite开发服务器会设置父进程NODE_ENV；在独立进程明确构建生产产物。
    // 初次受污染的产物保留在production-test-mode，不覆盖失败证据。
    execFileSync(process.execPath, [path.resolve('node_modules/vite/bin/vite.js'), 'build', '--mode', 'import-ui-test', '--outDir', out + '/production-verified'],
      { env: { ...process.env, NODE_ENV: 'production' }, stdio: 'inherit' });
    production = await vite.preview({ build: { outDir: out + '/production-verified' }, preview: { host: '127.0.0.1', port: 0, strictPort: true } });
    const run = async () => {
      for (const channel of ['chrome', 'msedge']) {
        const browser = await pw.chromium.launch({ channel, headless: true });
        const report = { channel, version: browser.version(), checks: [], errors: [], external: [], injectionRequests: [] }; reports.push(report);
        try {
          const json = await adversarial(browser, 'http://127.0.0.1:' + dev.httpServer.address().port, report);
          await productionGate(browser, 'http://127.0.0.1:' + production.httpServer.address().port, json, report);
          assert.deepEqual(report.errors, []); assert.deepEqual(report.external, []); assert.deepEqual(report.injectionRequests, []);
          console.log(JSON.stringify({ channel, checks: report.checks, markerObservation: report.markers.map(r => ({ kind: r.kind, error: r.error, inventoryUnchanged: r.inventoryUnchanged })), production: report.production }));
        } finally { await browser.close(); }
      }
    };
    await Promise.race([run(), new Promise((_, reject) => { timer = setTimeout(() => reject(Error('SEC-002受控浏览器预算180秒超限')), 180000); })]);
    await fs.writeFile(out + '/adversarial.json', JSON.stringify({ syntheticOnly: true, reports }, null, 2));
  } catch (error) { await fs.writeFile(out + '/adversarial-failure-' + Date.now() + '.json', JSON.stringify({ error: String(error), reports }, null, 2)); throw error; }
  finally { clearTimeout(timer); if (production) await new Promise(resolve => production.httpServer.close(resolve)); await dev.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
