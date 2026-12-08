const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { utils, write } = require('xlsx');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

const ready = page => page.waitForFunction(() => !document.querySelector('.app-shell').inert);
const saved = page => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
const wait = (page, selector, phrase) => page.locator(selector).filter({ hasText: phrase }).waitFor({ state: 'visible' });
const manage = (page, action) => page.locator('[data-manage="' + action + '"]');
const field = (page, name) => page.locator('#manage-form [name="' + name + '"]');
const submit = page => page.locator('button[type="submit"][form="manage-form"], #manage-form button[type="submit"]').first().click();
const status = (page, phrase) => wait(page, '#manage-status', phrase);
const wizard = (page, action) => page.locator('#import-root [data-action="' + action + '"]');
const openToolbox = async (page, selector) => {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator(selector).click();
};
const select = async (page, label) => {
  const parts = label.split(' · ').map(part => part.trim()).filter(Boolean);
  let locator = page.locator('#manage-items button[data-item-id]');
  for (const part of parts) locator = locator.filter({ hasText: part });
  await locator.first().click();
};
const backupFile = (name, text) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text) });

async function readDownload(page, click) {
  const pending = page.waitForEvent('download');
  await click();
  return fs.readFile(await (await pending).path(), 'utf8');
}

async function previewFile(page, file) {
  await openToolbox(page, '#btn-import');
  await page.locator('#import-root [role=dialog]').waitFor({ state: 'visible' });
  const detailed = wizard(page, 'switch-detailed');
  if (await detailed.isVisible()) await detailed.click();
  await page.locator('#wizard-file').setInputFiles(file);
  await page.getByText(/解析完成/).waitFor();
  await wizard(page, 'next').click();
  await wizard(page, 'next').click();
  await wizard(page, 'next').click();
  await wizard(page, 'batch-unlinked').click();
  await wizard(page, 'next').click();
}

const csvFixture = () => ({
  name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from('名称,瓶号,位置\n合成导入瓶,CSV-A1,合成柜一')
});

function xlsxFixture(bottle = 'XLSX-A1') {
  const workbook = utils.book_new();
  utils.book_append_sheet(workbook, utils.aoa_to_sheet([['名称', '瓶号', '位置'], ['合成表格瓶', bottle, '合成表格柜']]), '合成表');
  return { name: 'synthetic.xlsx', mimeType: 'application/octet-stream', buffer: write(workbook, { type: 'buffer', bookType: 'xlsx' }) };
}

async function importFile(page, file, production) {
  await previewFile(page, file);
  await wizard(page, 'commit').click();
  await page.locator('#import-root').getByText(production ? '库存已提交' : '测试库存已提交', { exact: true }).waitFor();
  await wizard(page, 'close').click();
}

function forceConcurrentRevision(page, production) {
  if (production) return page.evaluate(() => new Promise((resolve, reject) => {
    if (location.origin !== 'http://127.0.0.1:4173') return reject(Error('测试地址必须是固定环回地址'));
    const open = indexedDB.open('labstoich-reactions');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result, tx = database.transaction('inventoryMeta', 'readwrite');
      const store = tx.objectStore('inventoryMeta'), request = store.get('state');
      request.onsuccess = () => store.put({ ...request.result, inventoryRevision: request.result.inventoryRevision + 1 }, 'state');
      tx.onabort = () => { database.close(); reject(tx.error); };
      tx.oncomplete = () => { database.close(); resolve(); };
    };
  }));
  return page.evaluate(async () => {
    const { workbenchDatabaseName, isolatedInventoryWritesAllowed } = await import('/src/ui/import/access.ts');
    if (!isolatedInventoryWritesAllowed()) throw Error('隔离写入未启用');
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { bottle } = await import('/tests/storage/inventory-fixtures.ts');
    const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
    await repo.addInventoryItem(bottle('synthetic-concurrent', null), await repo.getInventoryRevision());
  });
}

async function closure(browser, url, { production = false, screenshot } = {}) {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await context.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  try {
    await page.goto(url);
    await ready(page);
    await page.locator('#reaction-name').fill('合成库存闭环');
    await saved(page);
    await importFile(page, csvFixture(), production);
    if (production) await importFile(page, xlsxFixture(), true);
    await openToolbox(page, '#btn-manage-inventory');
    await status(page, /已读取.*库存/);
    await select(page, '合成导入瓶 · CSV-A1 · 合成柜一');
    await field(page, 'location').fill('合成柜二');
    await forceConcurrentRevision(page, production);
    await submit(page);
    await status(page, '库存版本已变更');
    await manage(page, 'refresh').click();
    await status(page, /已读取.*库存/);
    await select(page, '合成导入瓶 · CSV-A1 · 合成柜一');
    await field(page, 'location').fill('合成柜二');
    await submit(page);
    await status(page, '库存瓶已保存');
    await select(page, '合成导入瓶 · CSV-A1 · 合成柜二');
    page.once('dialog', dialog => dialog.accept());
    await manage(page, 'archive').click();
    await status(page, '库存瓶已归档');

    await manage(page, 'add').click();
    await field(page, 'name').fill('合成双瓶');
    await field(page, 'mw').fill('abc');
    await field(page, 'bottle').fill('CSV-A1');
    await submit(page);
    await status(page, '须为有效数字');
    await field(page, 'mw').fill('100');
    await submit(page);
    const archivedDup = page.getByRole('dialog', { name: '检测到同类库存瓶' });
    await archivedDup.filter({ hasText: '已归档' }).waitFor({ state: 'visible' });
    await archivedDup.getByRole('button', { name: '取消', exact: true }).click();
    await status(page, '已归档');
    await field(page, 'bottle').fill('A-01');
    await field(page, 'location').fill('合成柜三');
    await field(page, 'notes').fill('=1+2');
    await submit(page);
    await status(page, '库存瓶已保存');
    await manage(page, 'add').click();
    await page.locator('#manage-more > summary').click();
    await page.locator('#manage-compound').selectOption({ label: '合成双瓶' });
    await field(page, 'bottle').fill('A-01');
    await submit(page);
    const activeDup = page.getByRole('dialog', { name: '检测到同类库存瓶' });
    await activeDup.filter({ hasText: 'A-01' }).waitFor({ state: 'visible' });
    await activeDup.getByRole('button', { name: '取消', exact: true }).click();
    await status(page, '疑似重复库存瓶');
    await field(page, 'bottle').fill('A-02');
    await field(page, 'location').fill('合成柜四');
    await submit(page);
    await status(page, '库存瓶已保存');

    const csv = await readDownload(page, () => manage(page, 'export').click());
    assert.match(csv, /A-01/);
    assert.match(csv, /A-02/);
    assert.match(csv, /"'=1\+2"/);
    assert.doesNotMatch(csv, /CSV-A1/);
    await manage(page, 'close').click();
    await page.locator('#inventory-single-mode').click();
    await page.locator('#search-input').fill('合成双瓶');
    await page.locator('#search-results li.search-item').last().waitFor();
    assert.equal(await page.locator('#search-results li.search-item').count(), 2);
    await page.locator('#search-results button').first().click();
    await page.locator('#btn-query-locations').click();
    await wait(page, '#reaction-locations', '合成柜三');
    await wait(page, '#reaction-locations', '合成柜四');
    if (screenshot) {
      await page.locator('#inventory-single-mode').click();
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: screenshot });
    }

    const full = await readDownload(page, async () => {
      await openToolbox(page, '#btn-backup-full-export');
    });
    const inventory = JSON.parse(full).data.inventory;
    const archived = inventory.items.find(item => item.bottleNumber === 'CSV-A1');
    assert.equal(archived.archived, true);
    assert.ok(inventory.origins.some(origin => origin.entityId === archived.inventoryItemId));
    assert.equal(inventory.batches.length, production ? 2 : 1);
    if (production) {
      assert.ok(inventory.items.some(item => item.bottleNumber === 'XLSX-A1'));
      assert.deepEqual(await page.evaluate(async () => (await indexedDB.databases()).map(database => [database.name, database.version])), [['labstoich-reactions', 4]]);
      const second = await context.newPage();
      await second.goto(url);
      await ready(second);
      await openToolbox(second, '#btn-manage-inventory');
      await status(second, /已读取.*库存/);
      assert.equal(await manage(second, 'add').isDisabled(), true);
      await manage(second, 'close').click();
      await previewFile(second, xlsxFixture('LOCK-A1'));
      assert.equal(await wizard(second, 'commit').isDisabled(), true);
      await wizard(second, 'close').click();
      await second.locator('#backup-file').setInputFiles(backupFile('synthetic-full.json', full));
      await second.locator('#backup-preview').waitFor();
      assert.equal(await second.locator('#backup-confirm').isDisabled(), true);
      await second.close();
    }
    await page.locator('#backup-file').setInputFiles(backupFile('synthetic-full.json', full));
    await page.locator('#backup-ack').check();
    await page.locator('#backup-confirm').click();
    await page.locator('#backup-preview').waitFor({ state: 'hidden' });
    await page.reload();
    await ready(page);
    await openToolbox(page, '#btn-manage-inventory');
    await status(page, /已读取.*库存/);
    await page.locator('#manage-archived').check();
    await select(page, '合成导入瓶 · CSV-A1 · 合成柜二');
    page.once('dialog', dialog => dialog.accept());
    await manage(page, 'archive').click();
    await status(page, '库存瓶已恢复');
    assert.deepEqual(errors, []);
    return full;
  } finally { await context.close(); }
}

async function productionGate(browser, url) {
  const page = await browser.newPage();
  try {
    await page.goto(url + '?import-ui-test=true');
    await ready(page);
    await openToolbox(page, '#btn-manage-inventory');
    await status(page, /已读取.*库存/);
    assert.equal(await manage(page, 'add').isDisabled(), true);
    assert.equal(await manage(page, 'export').isEnabled(), true);
    await wait(page, '#manage-boundary', '只读库存');
    await page.locator('#manage-form').dispatchEvent('submit');
    await status(page, '127.0.0.1:4173');
  } finally { await page.context().close(); }
}

module.exports = { closure, ready, saved, readDownload, importFile, playwright };

if (require.main === module) (async () => {
  const vite = await import('vite');
  const listen = { host: '127.0.0.1', port: 0, strictPort: true };
  const server = await vite.createServer({ mode: 'import-ui-test', server: listen });
  await server.listen();
  const preview = await vite.preview({ preview: listen });
  const address = instance => 'http://127.0.0.1:' + instance.httpServer.address().port;
  try {
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      try {
        await closure(browser, address(server));
        await productionGate(browser, address(preview));
        console.log(channel, browser.version(), '库存闭环及生产门禁 PASS');
      } finally { await browser.close(); }
    }
  } finally {
    await server.close();
    await new Promise(resolve => preview.httpServer.close(resolve));
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
