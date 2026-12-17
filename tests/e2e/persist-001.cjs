const assert = require('node:assert/strict');
const { selectColumnPreset, selectDose } = require('./workbench-controls.cjs');
const fs = require('node:fs');
const path = require('node:path');
let pw;
try { pw = require('playwright'); } catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }
const url = process.argv[2] || 'http://127.0.0.1:5192';
const journal = 'labstoich.reaction.recovery.v1';
(async () => {
  fs.mkdirSync('test-results/persist-001', { recursive: true });
  const profile = fs.mkdtempSync(path.resolve('test-results/persist-001/profile-'));
  let context;
  const errors = [], checks = [];
  async function launch() {
    context = await pw.chromium.launchPersistentContext(profile, { channel: 'chrome', headless: true });
    context.on('page', p => p.on('pageerror', e => errors.push(String(e))));
    const p = await context.newPage(); await p.goto(url); await p.locator('.dose-table').waitFor(); return p;
  }
  const field = (p, id, key) => p.locator(`input[data-row="${id}"][data-field="${key}"]`);
  const saved = p => p.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
  const snapshot = p => p.evaluate(async () => { const { state } = await import('/src/ui/model.ts'); return { reactionName: state.reactionName, rows: state.rows, baseReagentId: state.baseReagentId }; });
  try {
    let page = await launch();
    await saved(page); assert.match(await page.locator('#save-status').innerText(), /已保存/); checks.push('initial workspace initialized and saved');
    await selectColumnPreset(page, 'solution');
    await page.locator('#reaction-name').fill('fixture persistent reaction');
    await field(page, 'r1', 'mw').fill('200'); await field(page, 'r1', 'actual').fill('125'); await field(page, 'r1', 'purity').fill('80');
    await field(page, 'r2', 'eq').fill('2.50'); await field(page, 'r2', 'mw').fill('100'); await field(page, 'r2', 'purity').fill('99');
    await selectDose(page, 'r2', 'volume'); await field(page, 'r2', 'density').fill('0.800');
    await field(page, 'r4', 'mw').fill('bad draft'); await field(page, 'r4', 'eq').fill('0');
    await saved(page); const before = await snapshot(page);
    const result = await page.locator('tr[data-row="r2"] [data-col="dose"]').innerText();
    await page.reload(); await page.locator('.dose-table').waitFor(); await saved(page);
    assert.deepEqual(await snapshot(page), before); assert.equal(await page.locator('tr[data-row="r2"] [data-col="dose"]').innerText(), result);
    assert.equal(await field(page, 'r4', 'mw').inputValue(), 'bad draft'); checks.push('refresh preserves all draft inputs and recalculates actual core results');
    await page.locator('[data-action="set-baseline"][data-row="r2"]').click(); await field(page, 'r2', 'actual').fill('250'); await saved(page);
    const switched = await snapshot(page); await page.reload(); await page.locator('.dose-table').waitFor(); await saved(page); assert.deepEqual(await snapshot(page), switched); checks.push('baseline volume actual amount and purity restored');
    await page.locator('[data-action="delete-row"][data-row="r3"]').click(); await page.locator('#btn-undo-delete-top').click(); await saved(page);
    assert.deepEqual(await snapshot(page), switched); checks.push('delete undo final state persisted');
    // 不等350ms防抖结束便关闭页，恢复日志必须保住最后输入。
    await field(page, 'r2', 'eq').fill('1.10'); await page.close();
    page = await context.newPage(); await page.goto(url); await page.locator('.dose-table').waitFor(); await saved(page);
    assert.equal(await field(page, 'r2', 'eq').inputValue(), '1.10'); checks.push('close immediately before debounce and reopen recovers latest draft');
    await page.locator('#reaction-name').fill('fixture full browser restart'); await saved(page);
    const restarted = await snapshot(page); await context.close(); page = await launch(); await saved(page); assert.deepEqual(await snapshot(page), restarted); checks.push('full browser process restart same origin restores inputs');
    const other = await context.newPage(); await other.goto(url); await other.locator('.dose-table').waitFor(); assert.match(await other.locator('#save-status').innerText(), /其他页面/); await other.close(); checks.push('second editor cannot overwrite first');
    // 写入错误不能伪称成功，同步日志仍在。
    await page.evaluate(() => { IDBObjectStore.prototype.put = function () { throw new DOMException('fixture quota', 'QuotaExceededError'); }; });
    await field(page, 'r2', 'eq').fill('1.05'); await page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'failed');
    assert.ok(await page.evaluate(key => localStorage.getItem(key)?.includes('1.05'), journal)); checks.push('IndexedDB write failure shown and recovery journal retained');
    await page.reload(); await page.locator('.dose-table').waitFor(); await saved(page); assert.equal(await field(page, 'r2', 'eq').inputValue(), '1.05');
    // 损坏日志或未来版本均禁止默认演示覆盖；不删除任何原数据。
    for (const raw of ['{damaged', JSON.stringify({ schemaVersion: 99 })]) {
      await page.evaluate(({ key, raw }) => localStorage.setItem(key, raw), { key: journal, raw });
      await page.reload(); await page.locator('.dose-table').waitFor(); assert.match(await page.locator('#save-status').innerText(), /保存失败/);
      await page.locator('#reaction-name').fill('must not overwrite'); await page.waitForTimeout(450);
      assert.equal(await page.evaluate(key => localStorage.getItem(key), journal), raw);
    }
    checks.push('corrupt and unsupported version preserved without demo overwrite');
    await page.addInitScript(() => { indexedDB.open = () => { throw new Error('fixture read unavailable'); }; });
    await page.reload(); await page.locator('.dose-table').waitFor(); assert.match(await page.locator('#save-status').innerText(), /保存失败/); checks.push('IndexedDB unavailable read failure stays visible');
    await page.addInitScript(() => { navigator.locks.request = () => Promise.reject(new Error('fixture lock unavailable')); });
    await page.reload(); await page.locator('.dose-table').waitFor(); assert.match(await page.locator('#save-status').innerText(), /保存失败/);
    assert.deepEqual(errors, []);
    fs.writeFileSync('test-results/persist-001/report.json', JSON.stringify({ checks, errors }, null, 2)); console.log(JSON.stringify({ checks, errors }, null, 2));
  } finally { await context?.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
