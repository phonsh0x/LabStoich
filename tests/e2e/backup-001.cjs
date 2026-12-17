const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const { selectColumnPreset, selectDose } = require('./workbench-controls.cjs');
let pw; try { pw = require('playwright'); } catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }
(async () => {
  const browser = await pw.chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const errors = [], checks = [];
  page.on('pageerror', e => errors.push(String(e)));
  const saved = () => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
  const input = (id, field) => page.locator(`input[data-row="${id}"][data-field="${field}"]`);
  const state = () => page.evaluate(async () => { const { state } = await import('/src/ui/model.ts'); return { name: state.reactionName, rows: state.rows, base: state.baseReagentId, layout: state.layout }; });
  const dbValues = () => page.evaluate(async () => {
    const { openDatabase } = await import('/src/storage/database.ts');
    const db = await openDatabase(indexedDB);
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('drafts'), store = tx.objectStore('drafts'), result = {};
        for (const key of ['current', 'before-restore', 'restore-pending']) { const r = store.get(key); r.onsuccess = () => { result[key] = r.result; }; }
        tx.oncomplete = () => resolve(result); tx.onabort = () => reject(tx.error);
      });
    } finally { db.close(); }
  });
  const choose = (buffer, name = 'fixture.json') => page.locator('#backup-file').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(buffer) });
  const confirm = async () => { await page.locator('#backup-confirm').click(); await page.waitForFunction(() => !document.querySelector('#backup-preview').open); };
  try {
    await page.goto(process.argv[2] || 'http://127.0.0.1:5193'); await page.locator('.dose-table').waitFor();
    await selectColumnPreset(page, 'solution'); await page.locator('#reaction-name').fill('fixture backup');
    await input('r1', 'mw').fill('200'); await input('r1', 'actual').fill('125'); await input('r1', 'purity').fill('80');
    await input('r2', 'mw').fill('100'); await selectDose(page, 'r2', 'volume'); await input('r2', 'density').fill('0.800');
    await input('r4', 'mw').fill('bad draft'); await input('r4', 'eq').fill('0');
    await page.evaluate(async () => { const m = await import('/src/ui/model.ts'); m.moveColumn('eq', 'mw', 'after'); m.saveWidth('eq', 135); });
    await page.locator('#toolbox-menu > summary').click(); await input('r2', 'eq').fill('1.10');
    const downloading = page.waitForEvent('download'); await page.locator('#btn-backup-export').click(); const download = await downloading;
    assert.match(download.suggestedFilename(), /^LabStoich-Backup-\d{8}-\d{6}\.json$/);
    fs.mkdirSync('test-results/backup-001', { recursive: true }); await download.saveAs('test-results/backup-001/fixture.json');
    const raw = fs.readFileSync('test-results/backup-001/fixture.json', 'utf8'), backup = JSON.parse(raw), original = await state();
    assert.equal(backup.data.reaction.reagents[1].rawInputs.eq, '1.10'); assert.deepEqual(backup.data.reaction.reagents, original.rows); assert.deepEqual(backup.data.layout, original.layout);
    checks.push('real download contains latest pending edit full draft and custom layout');
    await page.locator('#reaction-name').fill('fixture modified'); await input('r2', 'mw').fill('250'); await saved(); const modified = await state(), beforeCancel = await dbValues();
    await choose(raw); await page.locator('#backup-preview').waitFor(); assert.match(await page.locator('#backup-summary').innerText(), /替换当前/);
    await page.locator('#backup-cancel').click(); assert.deepEqual(await state(), modified); assert.deepEqual(await dbValues(), beforeCancel); checks.push('preview cancel preserves memory and database');
    await choose(raw); await confirm(); assert.deepEqual(await state(), original); await page.reload(); await page.locator('.dose-table').waitFor(); await saved(); assert.deepEqual(await state(), original);
    assert.equal(await input('r4', 'mw').inputValue(), 'bad draft'); assert.equal(await input('r2', 'density').inputValue(), '0.800'); checks.push('confirmed restore preserves inputs order mode purity density and layout after refresh');
    await page.locator('#reaction-name').fill('fixture failure protection'); await saved(); const protectedState = await state(), protectedDb = await dbValues();
    await page.evaluate(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function(value, key) { if (key === 'current') throw new Error('fixture transaction failed'); return put.call(this, value, key); }; });
    await choose(raw); await page.locator('#backup-confirm').click(); await page.waitForFunction(() => document.querySelector('#backup-error').textContent.includes('failed'));
    assert.deepEqual(await state(), protectedState); assert.deepEqual(await dbValues(), protectedDb); await page.locator('#backup-cancel').click(); checks.push('failed IDB restore aborts every write and retains old data');
    await page.reload(); await page.locator('.dose-table').waitFor(); await saved();
    await page.evaluate(() => { const set = Storage.prototype.setItem; Storage.prototype.setItem = function(key, value) { if (key === 'labstoich.reaction.recovery.v1') throw new Error('fixture journal blocked'); return set.call(this, key, value); }; });
    await choose(raw); await confirm(); assert.match(await page.locator('#backup-status').innerText(), /数据已恢复.*辅助日志同步未完成/);
    assert.ok((await dbValues())['restore-pending']); assert.equal((await dbValues())['before-restore'].draft.reactionName, protectedState.name);
    await page.locator('#reaction-name').fill('must not autosave while pending'); await page.waitForTimeout(500); assert.equal((await dbValues()).current.reactionName, original.name);
    await page.reload(); await page.locator('.dose-table').waitFor(); await saved(); assert.deepEqual(await state(), original); assert.equal((await dbValues())['restore-pending'], undefined);
    checks.push('postcommit journal failure keeps checkpoint pauses old writes and replays on reopen');
    const invalidBefore = await state(), invalidDb = await dbValues();
    for (const [text, name] of [['{broken', 'bad.json'], ['{}', 'bad.txt'], [JSON.stringify({ ...backup, formatVersion: 9 }), 'future.json'], ['{"__proto__":{}}', 'evil.json']]) {
      await choose(text, name); await page.waitForFunction(() => document.querySelector('#backup-status').textContent.includes('失败')); assert.equal(await page.locator('#backup-preview').isVisible(), false); assert.match(await page.locator('#backup-status').innerText(), /失败/);
    }
    assert.deepEqual(await state(), invalidBefore); assert.deepEqual(await dbValues(), invalidDb); checks.push('malformed incompatible dangerous and non JSON files never overwrite');
    const malicious = structuredClone(backup); malicious.data.reaction.reactionName = '<img src=x onerror="window.fixtureExecuted=1">';
    await choose(JSON.stringify(malicious)); await page.screenshot({ path: 'test-results/backup-001/preview.png', fullPage: true }); await confirm();
    assert.equal(await page.evaluate(() => window.fixtureExecuted), undefined); assert.equal(await page.locator('#reaction-name').inputValue(), malicious.data.reaction.reactionName); checks.push('imported text displayed literally without script execution');
    await page.evaluate(() => { URL.createObjectURL = () => { throw Error('fixture download failure'); }; });
    if (!(await page.locator('#toolbox-menu').evaluate(e => e.open))) await page.locator('#toolbox-menu > summary').click();
    await page.locator('#btn-backup-export').click(); await page.waitForFunction(() => document.querySelector('#backup-status').textContent.includes('download failure')); checks.push('export failure never reports download success');
    assert.deepEqual(errors, []); console.log(JSON.stringify({ checks, errors }, null, 2)); fs.writeFileSync('test-results/backup-001/report.json', JSON.stringify({ checks, errors }, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
