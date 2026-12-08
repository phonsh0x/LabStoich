/* Chrome 验收只连接随机本地来源，库存使用合成夹具及隔离数据库。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { utils, write } = require('xlsx');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

const out = 'test-results/import-ui-001d';
const dialog = page => page.locator('#import-root [role=dialog]');
const action = (page, name) => dialog(page).locator('[data-action="' + name + '"]');
const fileInput = page => dialog(page).locator('#wizard-file');
const rows = page => dialog(page).locator('.preview-row');
const open = async page => {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator('#btn-import').click();
  await dialog(page).waitFor();
  await action(page, 'switch-detailed').click();
};
const next = page => action(page, 'next').click();
const close = async page => { await action(page, 'close').click(); await dialog(page).waitFor({ state: 'detached' }); };
const selectFile = (page, name, buffer) => fileInput(page).setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
const awaitParsed = page => dialog(page).getByText(/解析完成/).waitFor();
const waitRows = (page, count) => page.waitForFunction(count => document.querySelectorAll('#import-root .preview-row').length === count, count);
const ready = page => page.waitForFunction(() => !document.querySelector('.app-shell').inert);

function workbook() {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    ['合成库存样本'],
    ['名称', 'CAS', '位置', '瓶号', 'MW', 'HPLC纯度', '密度', '组成条件', '密度来源', '密度参考温度'],
    ['合成化合物', '64-17-5', '合成 A', '0001', 46.07, '98.5%', '0.80 g/mL', '合成组成', '合成来源', 20],
    ['合成化合物', '64-17-5', '合成 B', '0002', 46.07, '97%', '', '', '', ''],
    ['合成化合物', '64-17-5', '合成重复', '0001', 46.07, '96%', '', '', '', ''],
  ]), '合成主库');
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    ['房间', '名称', 'CAS', '批号', '备注'],
    ['合成 C', '合成新身份', '67-56-1', '0004', ''],
    ['', '合成待核', 'BAD-CAS', '0005', ''],
    ['', '', '', '0006', '缺名称'],
  ]), '合成次库');
  utils.book_append_sheet(book, utils.aoa_to_sheet([['名称'], ['虚构隐藏测试']]), '合成隐藏');
  utils.book_set_sheet_visibility(book, '合成隐藏', 1);
  return write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}
async function localContext(browser, url, viewport = { width: 1366, height: 768 }) {
  const host = new URL(url).host, external = [], exceptions = [], requests = [];
  const context = await browser.newContext({ viewport, acceptDownloads: true });
  const watch = value => {
    const address = new URL(value);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(address.protocol)) {
      requests.push(address.pathname);
      if (address.host !== host) external.push(value);
    }
  };
  context.on('request', req => watch(req.url()));
  context.on('page', page => {
    page.on('pageerror', err => exceptions.push(err.message));
    page.on('websocket', ws => watch(ws.url()));
  });
  await context.route('**/*', route => {
    const address = new URL(route.request().url());
    return ['http:', 'https:'].includes(address.protocol) && address.host !== host ? route.abort() : route.continue();
  });
  return { context, external, exceptions, requests };
}
async function screenshots(page, phase) {
  for (const [width, height] of [[1366, 768], [1920, 1080], [2560, 1440]]) {
    await page.setViewportSize({ width, height });
    await page.evaluate(() => document.fonts.ready);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true, phase + ' 根布局超宽');
    await page.screenshot({ path: path.join(out, phase + '-' + width + 'x' + height + '.png') });
  }
  await page.setViewportSize({ width: 1366, height: 768 });
}
async function decision(page, text, value, { ack, reason } = {}) {
  await rows(page).filter({ hasText: text }).locator('[data-expand]').click();
  const detail = dialog(page).locator('.preview-detail');
  await detail.locator('[data-row-choice]').selectOption(value);
  if (ack) await detail.locator('[data-row-ack]').check();
  if (reason) await detail.locator('[data-row-reason]').fill(reason);
  if (reason) await detail.locator('[data-row-reason]').press('Tab');
}
async function csvPreview(page, name, text, count = 1) {
  await open(page);
  await selectFile(page, name, Buffer.from(text));
  await awaitParsed(page);
  await next(page); await next(page); await next(page);
  await waitRows(page, count);
}
async function singlePlan(page, label) {
  await csvPreview(page, '合成.csv', '名称,瓶号\n' + label + ',0007');
  await action(page, 'batch-unlinked').click();
  await next(page);
  await dialog(page).getByText('核对待提交计划').waitFor();
}
async function archive(page) {
  return page.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { ISOLATED_IMPORT_DATABASE } = await import('/src/ui/import/access.ts');
    return createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE).readInventoryArchive();
  });
}

async function isolated(browser, url) {
  const { context, external, exceptions } = await localContext(browser, url);
  const checks = [];
  try {
    const page = await context.newPage();
    await page.goto(url); await ready(page);
    await screenshots(page, 'workbench');
    assert.match(await page.locator('#btn-backup-export').textContent(), /导出反应备份/);
    assert.equal(await page.evaluate(() => document.fonts.check('12px Inter')), true);
    await page.evaluate(async () => {
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { ISOLATED_IMPORT_DATABASE, openImportAccess } = await import('/src/ui/import/access.ts');
      if (!openImportAccess().canWrite) throw Error('隔离写入门禁未启用');
      const { compound, bottle } = await import('/tests/storage/inventory-fixtures.ts');
      const entity = compound('known', '64-17-5');
      const raw = bottle('existing-bottle', 'known', '合成 A');
      await createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE).writeInventory({ expectedInventoryRevision: 0,
        addCompounds: [entity], addItems: [{ ...raw, laboratoryId: 'fixture-lab', bottleNumber: '0001',
          dataSources: [{ ...raw.dataSources[0], fields: [...raw.dataSources[0].fields, 'bottleNumber'] }] }] });
    });
    await open(page);
    await selectFile(page, '旧格式.xls', Buffer.from('synthetic'));
    await dialog(page).getByText('.xls 格式尚未支持，目前只接受 .xlsx 与 .csv。').waitFor();
    await selectFile(page, '合成库存.xlsx', workbook());
    await awaitParsed(page); await next(page);
    assert.equal(await dialog(page).locator('[data-sheet=sheet-3]').isChecked(), false);
    const header = dialog(page).locator('[data-header=sheet-1]');
    await header.fill('2'); await header.press('Tab');
    await dialog(page).locator('[data-first-row=sheet-1][value="3"]').waitFor();
    for (const id of ['sheet-1', 'sheet-2']) {
      const lab = dialog(page).locator('[data-laboratory="' + id + '"]');
      await lab.fill('fixture-lab'); await lab.press('Tab');
    }
    await dialog(page).locator('[data-use-sheet-name=sheet-2]').click();
    assert.equal(await action(page, 'next').isDisabled(), true);
    await dialog(page).locator('[data-confirm-location=sheet-2]').check();
    await next(page);
    await dialog(page).locator('[data-sheet-tab=sheet-1]').click();
    await dialog(page).locator('[data-purity-kind=sheet-1]').selectOption('hplc-area-percent');
    await dialog(page).locator('[data-mw-unit=sheet-1]').check();
    await dialog(page).locator('[data-sheet-tab=sheet-2]').click();
    assert.equal(await dialog(page).locator('[data-map="sheet-2:1"]').inputValue(), 'room');
    assert.equal(await dialog(page).locator('[data-map="sheet-2:2"]').inputValue(), 'name');
    await screenshots(page, 'mapping');
    await next(page); await waitRows(page, 6);
    checks.push('真实 XLSX 三表独立映射、隐藏表未选、手动位置确认、HPLC 数值口径、旧 XLS 拒绝');
    assert.match(await rows(page).filter({ hasText: '合成 A' }).innerText(), /现有库存疑似重复.*批内疑似重复/s);
    assert.match(await rows(page).filter({ hasText: '合成待核' }).innerText(), /待复核/);
    await decision(page, '合成 A', 'link:known', { ack: true });
    await decision(page, '合成 B', 'link:known');
    await decision(page, '合成重复', 'skip');
    await decision(page, '合成新身份', 'create-compound');
    await decision(page, '合成待核', 'leave-unlinked', { ack: true });
    await dialog(page).locator('.preview-detail details summary').click();
    assert.match(await dialog(page).locator('.preview-detail').innerText(), /BAD-CAS.*invalid-cas-format/s);
    await screenshots(page, 'review');
    await action(page, 'batch-skip-blocked').click();
    await next(page);
    await dialog(page).getByText('decision-required', { exact: true }).waitFor();
    await decision(page, '合成 A', 'link:known', { ack: true, reason: '虚构独立瓶，已人工核对' });
    await next(page);
    await dialog(page).getByText('核对待提交计划').waitFor();
    assert.deepEqual(await dialog(page).locator('.stat-value').allTextContents(), ['1', '4', '2', '6']);
    await screenshots(page, 'confirmation');
    await action(page, 'commit').click();
    await dialog(page).getByText('测试库存已提交').waitFor();
    await screenshots(page, 'receipt');
    const stored = await archive(page);
    assert.equal(stored.inventoryRevision, 2);
    assert.equal(stored.batches.length, 1);
    assert.equal(stored.items.length, 5);
    assert.equal(stored.items.filter(item => item.bottleNumber === '0001').length, 2);
    assert.equal(stored.items.find(item => item.bottleNumber === '0002').purity.kind, 'hplc-area-percent');
    assert.equal(stored.items.find(item => item.batchNumber === '0005').location.rawText, '合成次库');
    assert.equal(stored.items.find(item => item.batchNumber === '0005').compoundId, null);
    assert.equal(stored.densityBindings.length, 1);
    assert.equal(stored.densityBindings[0].bottleDensity.verificationStatus, 'unverified');
    const cas = stored.origins.find(origin => origin.sheetName === '合成次库' && origin.rowNumber === 3).fields.find(field => field.target === 'cas');
    assert.equal(cas.raw, 'BAD-CAS');
    assert.equal(cas.columnIndex, 3);
    checks.push('库存修订比对、批内及既有重复、三种关联决定、阻止行处理、原因和统计、原始行列');
    await page.close();
    const reopened = await context.newPage();
    await reopened.goto(url); await ready(reopened); await open(reopened);
    await action(reopened, 'recover-receipt').click();
    await dialog(reopened).getByText('已恢复原提交回执').waitFor();
    assert.deepEqual(await archive(reopened), stored);
    await close(reopened);
    checks.push('真实事务成功，关页重开可查询原回执，库存及修订不重复变化');

    await singlePlan(reopened, '合成并发过期');
    const peer = await context.newPage();
    await peer.goto(url);
    await peer.evaluate(async () => {
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { ISOLATED_IMPORT_DATABASE } = await import('/src/ui/import/access.ts');
      const { compound } = await import('/tests/storage/inventory-fixtures.ts');
      await createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE).addCompound(compound('other-tab'), 2);
    });
    await dialog(reopened).getByText(/旧预览和本次人工决定已失效/).waitFor();
    await peer.close();
    assert.equal(await action(reopened, 'commit').count(), 0);
    assert.equal((await archive(reopened)).batches.length, 1);
    await close(reopened);
    checks.push('变更库存修订后 UI 作废旧计划和行决定，要求重新比对');

    await singlePlan(reopened, '合成回滚重试');
    const before = await archive(reopened);
    const requestText = await dialog(reopened).locator('.confirm-note code').first().innerText();
    await reopened.evaluate(() => {
      const add = IDBObjectStore.prototype.add;
      window.fixtureOriginalAdd = add;
      IDBObjectStore.prototype.add = function (...args) {
        if (this.name === 'importOrigins') throw new DOMException('synthetic quota', 'QuotaExceededError');
        return add.apply(this, args);
      };
    });
    await action(reopened, 'commit').click();
    await dialog(reopened).getByText('quota-exceeded', { exact: true }).waitFor();
    assert.deepEqual(await archive(reopened), before);
    await reopened.evaluate(() => { IDBObjectStore.prototype.add = window.fixtureOriginalAdd; });
    assert.equal(await dialog(reopened).locator('.confirm-note code').first().innerText(), requestText);
    await close(reopened);
    await open(reopened);
    await action(reopened, 'recover-receipt').click();
    await dialog(reopened).getByText(/暂未查询到这笔请求的已提交回执/).waitFor();
    await close(reopened);
    await singlePlan(reopened, '合成回滚重试');
    assert.equal(await dialog(reopened).locator('.confirm-note code').first().innerText(), requestText);
    await action(reopened, 'commit').click();
    await dialog(reopened).getByText('测试库存已提交').waitFor();
    const after = await archive(reopened);
    assert.equal(after.inventoryRevision, before.inventoryRevision + 1);
    assert.ok(after.batches.some(batch => batch.requestId === requestText));
    await close(reopened);
    checks.push('来源写失败时整体回滚，保留请求号，修复故障后同请求安全重试');

    await open(reopened);
    const gbk = Buffer.from('c3fbb3c62cc6bfbac50d0ad6d0cec42c303030310d0a', 'hex'); // 名称,瓶号 / 中文,0001
    await selectFile(reopened, '合成旧编码.csv', gbk);
    await dialog(reopened).getByText('解析失败', { exact: true }).waitFor();
    await dialog(reopened).locator('[data-encoding]').selectOption('gbk');
    await awaitParsed(reopened);
    await next(reopened); await next(reopened); await next(reopened); await waitRows(reopened, 1);
    assert.match(await rows(reopened).innerText(), /中文/);
    await close(reopened);
    checks.push('中文 CSV 严格编码错误与 GBK 重试');

    const observe = await context.newPage();
    await observe.goto(url); await ready(observe); await open(observe);
    const count = 40_000;
    const csv = Buffer.from('名称,瓶号,位置\n' + Array.from({ length: count }, (_, i) => '合成试剂 ' + i + ',F' + i + ',合成柜').join('\n'));
    await selectFile(observe, '合成性能.csv', csv);
    await action(observe, 'cancel-parse').click();
    await dialog(observe).getByText('已取消解析', { exact: true }).waitFor();
    assert.equal(await action(observe, 'next').isDisabled(), true);
    await selectFile(observe, '合成性能.csv', csv);
    await awaitParsed(observe);
    await next(observe); await next(observe);
    const start = performance.now();
    await next(observe); await waitRows(observe, 50);
    const previewMs = +(performance.now() - start).toFixed(1);
    assert.match(await dialog(observe).locator('.pager').innerText(), /40000 条，第 1 \/ 800 页/);
    await dialog(observe).locator('[data-page=next]').click();
    await waitRows(observe, 50);
    assert.match(await dialog(observe).locator('.pager').innerText(), /第 2 \/ 800 页/);
    await close(observe);
    checks.push('解析取消不保留结果，40,000 行预览限制 DOM 为 50 行，并可翻页');
    assert.deepEqual(external, []); assert.deepEqual(exceptions, []);
    return { checks, previewMs, rowsPerPage: 50, externalRequests: external.length, errors: exceptions.length };
  } finally { await context.close(); }
}
async function gate(browser, url, production) {
  const { context, external, exceptions, requests } = await localContext(browser, url);
  try {
    const page = await context.newPage();
    await page.goto(url + '?import-ui-test=true'); await ready(page);
    assert.equal(requests.some(pathname => /wizard-|parse-workbook-|xlsx/.test(pathname)), false);
    await singlePlan(page, '合成门禁');
    assert.match(await dialog(page).locator('.wizard-demo-notice').innerText(), /当前地址仅可预览.*127\.0\.0\.1:4173/);
    assert.equal(await action(page, 'commit').isDisabled(), true);
    if (!production) {
      const direct = await page.evaluate(async () => {
        const { openImportAccess } = await import('/src/ui/import/access.ts');
        localStorage.setItem('labstoich.import-ui.last-receipt.v1', '{"requestId":"fake-local-flag"}');
        const access = openImportAccess();
        try { await access.commit({}); return false; }
        catch (error) { return !access.canWrite && /当前地址仅可预览.*127\.0\.0\.1:4173/.test(error.message); }
      });
      assert.equal(direct, true);
    }
    await action(page, 'commit').evaluate(button => { button.disabled = false; button.click(); });
    await dialog(page).getByText('核对待提交计划').waitFor();
    const db = await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('labstoich-reactions');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const tx = database.transaction(['inventoryItems', 'importBatches'], 'readonly');
        const items = tx.objectStore('inventoryItems').count(), batches = tx.objectStore('importBatches').count();
        tx.oncomplete = () => { database.close(); resolve([items.result, batches.result]); };
      };
    }));
    assert.deepEqual(db, [0, 0]);
    if (production) {
      assert.ok(requests.some(pathname => /wizard-/.test(pathname)));
      assert.ok(requests.some(pathname => /parse-workbook-/.test(pathname)));
      await close(page);
      await context.setOffline(true);
      await page.locator('input[data-field="eq"][data-row="r2"]').fill('1.25');
      assert.match(await page.locator('tr[data-row="r2"] td[data-col="mmol"]').innerText(), /2\.500/);
      await page.locator('#btn-query-locations').click();
      await page.locator('#locator-filter').waitFor({ state: 'visible' });
      assert.match(await page.locator('#locator-status').innerText(), /没有可查询的库存.*5 行.*找到 0 行/);
      await csvPreview(page, '合成离线.csv', '名称,瓶号\n离线样品,0022');
      assert.match(await rows(page).innerText(), /离线样品/);
    }
    assert.deepEqual(external, []); assert.deepEqual(exceptions, []);
    return { locked: true, directGatewayChecked: !production, loadedAssetsOffline: production, locationQueryOffline: production, errors: exceptions.length };
  } finally { await context.close(); }
}
async function useVite(vite, mode, fn) {
  const options = { host: '127.0.0.1', port: 0, strictPort: true };
  const server = mode === 'production' ? await vite.preview({ preview: options })
    : await vite.createServer({ mode, server: options });
  if (mode !== 'production') await server.listen();
  try {
    const address = server.httpServer.address();
    assert.equal(address.address, '127.0.0.1');
    return await fn('http://127.0.0.1:' + address.port);
  } finally { await server.close(); }
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const vite = await import('vite');
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  try {
    const report = { browser: browser.version(),
      isolated: await useVite(vite, 'import-ui-test', url => isolated(browser, url)),
      development: await useVite(vite, 'development', url => gate(browser, url, false)),
      production: await useVite(vite, 'production', url => gate(browser, url, true)) };
    fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
