const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { closure, ready, saved, readDownload, playwright } = require('./inventory-management.cjs');
const origin = 'http://127.0.0.1:4173';
const oldZip = process.argv[2];
const target = process.argv[3];
const screenshot = process.argv[4];
const download = page => readDownload(page, async () => {
  await page.locator('.backup-menu summary').click();
  await page.locator('#btn-backup-full-export').click();
});
const choose = (page, text) => page.locator('#backup-file').setInputFiles({
  name: 'synthetic-backup.json', mimeType: 'application/json', buffer: Buffer.from(text)
});
const navigate = async page => { await page.goto(origin); await ready(page); };

async function processServer(exe, args, cwd, compiled = false) {
  const child = spawn(exe, args, { cwd, windowsHide: true });
  let stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  const exited = once(child, 'exit');
  try {
    const data = await Promise.race([once(child.stdout, 'data'), exited.then(() => { throw new Error(stderr); })]);
    assert.match(data[0].toString('utf8'), /127\.0\.0\.1:4173/);
    const response = await fetch(origin);
    assert.equal(response.ok, true);
    assert.match(response.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
    if (compiled) assert.ok(response.headers.get('X-LabStoich-Assets'));
  } catch (error) {
    if (child.exitCode === null) child.kill();
    await exited;
    throw error;
  }
  return async () => { child.kill(); await exited; };
}

async function newServer() {
  if (target?.endsWith('.exe')) return processServer(path.resolve(target), ['--no-browser'], process.cwd(), true);
  if (target !== '-preview') return processServer(process.execPath, ['serve-offline.mjs'], path.resolve(target));
  const vite = await import('vite');
  const server = await vite.preview({ preview: { host: '127.0.0.1', port: 4173, strictPort: true } });
  return () => new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}

async function isolatedContext(browser) {
  const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1500, height: 850 } });
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  return context;
}

async function legacyPage(context) {
  const page = await context.newPage();
  await navigate(page);
  await page.locator('#reaction-name').fill('合成 v1.0 草稿');
  await saved(page);
  await page.evaluate(async () => {
    if (location.origin !== 'http://127.0.0.1:4173') throw Error('需要固定测试地址');
    await new Promise((resolve, reject) => {
      const open = indexedDB.open('labstoich-reactions', 2);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const tx = database.transaction(['inventoryItems', 'inventoryMeta'], 'readwrite');
        tx.onabort = () => { database.close(); reject(tx.error); };
        tx.oncomplete = () => { database.close(); resolve(); };
        tx.objectStore('inventoryItems').add({ inventoryItemId: 'v10-synthetic', compoundId: null,
          laboratoryId: null, originalImportName: '合成旧库存', bottleNumber: 'V10-01', verificationStatus: 'user-input',
          dataSources: [{ sourceId: 'synthetic-v10', kind: 'user-input', reference: '合成旧版夹具',
            fields: ['inventoryItemId', 'originalImportName', 'bottleNumber'] }] });
        tx.objectStore('inventoryMeta').put({ schemaVersion: 1, inventoryRevision: 1 }, 'state');
      };
    });
  });
  return page;
}

async function verifyLegacy(page) {
  await page.locator('#search-input').fill('合成旧库存');
  await page.locator('#search-results').getByText('合成旧库存').waitFor();
  assert.equal(await page.locator('#reaction-name').inputValue(), '合成 v1.0 草稿');
}

if (require.main === module) (async () => {
  if (!oldZip || !target) throw Error('需要已解包的旧 ZIP 目录、新版 EXE、ZIP 目录或 -preview');
  let stop;
  const browsers = [], reports = [];
  try {
    stop = await processServer(process.execPath, ['serve-offline.mjs'], path.resolve(oldZip));
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      const context = await isolatedContext(browser);
      const state = { browser, context, channel };
      browsers.push(state);
      const page = await legacyPage(context);
      state.oldBackup = await download(page);
      assert.equal(JSON.parse(state.oldBackup).data.inventory.items[0].inventoryItemId, 'v10-synthetic');
      await page.close();
    }
    await stop(); stop = undefined;
    stop = await newServer();
    for (const state of browsers) {
      const page = await state.context.newPage();
      await navigate(page);
      await verifyLegacy(page);
      await saved(page);
      await choose(page, state.oldBackup);
      await page.locator('#backup-ack').check();
      await page.locator('#backup-confirm').click();
      await page.locator('#backup-preview').waitFor({ state: 'hidden' });
      await verifyLegacy(page);
      await page.close();
      state.archivedBackup = await closure(state.browser, origin, { production: true,
        screenshot: state.channel === 'msedge' ? screenshot : undefined });
    }
    await stop(); stop = undefined;
    stop = await processServer(process.execPath, ['serve-offline.mjs'], path.resolve(oldZip));
    for (const state of browsers) {
      const page = await state.context.newPage();
      await navigate(page);
      await verifyLegacy(page);
      await choose(page, state.archivedBackup);
      await page.locator('#backup-status').filter({ hasText: '备份操作失败' }).waitFor();
      assert.equal(await page.locator('#backup-preview').isVisible(), false);
      await verifyLegacy(page);
      const after = JSON.parse(await download(page)).data.inventory;
      assert.deepEqual(after.items, JSON.parse(state.oldBackup).data.inventory.items);
      reports.push({ browser: state.channel, version: state.browser.version(), productionClosure: true,
        fixedOrigin: origin, persistentUpgrade: true, legacyBackupRestore: true,
        archivedBackupRejectedByV10WithoutMutation: true, secondTabWritesBlocked: true });
      await page.close();
    }
    const json = JSON.stringify(reports, null, 2);
    console.log(json);
    if (screenshot) await fs.writeFile(path.join(path.dirname(screenshot), 'production-acceptance.json'), json + '\n');
  } finally {
    await Promise.all(browsers.map(state => state.browser.close()));
    await stop?.();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });

module.exports = { origin, download, choose, navigate, processServer, isolatedContext, legacyPage, verifyLegacy };
