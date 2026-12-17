/* 全部操作位于随机环回 Origin 和临时 Chrome 上下文，夹具为合成数据。 */
const assert = require('node:assert/strict');
const { assertColumnPreset, selectColumnPreset } = require('./workbench-controls.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

const out = 'test-results/backup-002';
const preview = page => page.locator('#backup-preview');
const choose = (page, raw) => page.locator('#backup-file').setInputFiles({ name: 'synthetic.json', mimeType: 'application/json', buffer: Buffer.from(raw) });
const waitText = (page, selector, text) => page.waitForFunction(({ selector, text }) =>
  document.querySelector(selector)?.textContent.includes(text), { selector, text });
const saved = page => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
const archiveWithoutRevision = ({ inventoryRevision, ...data }) => data;

async function goto(page, url) {
  await page.goto(url);
  await page.waitForFunction(() => !document.querySelector('.app-shell').inert);
}

async function download(page, full = true) {
  if (!(await page.locator('#toolbox-menu').evaluate(element => element.open))) await page.locator('#toolbox-menu > summary').click();
  const pending = page.waitForEvent('download');
  await page.locator(full ? '#btn-backup-full-export' : '#btn-backup-export').click();
  const file = await pending;
  assert.match(file.suggestedFilename(), full ? /^LabStoich-FullBackup-\d{8}-\d{6}\.json$/ : /^LabStoich-Backup-\d{8}-\d{6}\.json$/);
  return fs.readFile(await file.path(), 'utf8');
}

async function confirm(page, full = true) {
  if (full) await page.locator('#backup-ack').check();
  await page.locator('#backup-confirm').click();
  await preview(page).waitFor({ state: 'hidden' });
}

function browserFixture(page, method, argument) {
  return page.evaluate(async ({ method, argument }) => {
    const methods = await import('/tests/storage/full-backup-browser.ts');
    return methods[method](argument);
  }, { method, argument });
}

function readState(page) {
  return page.evaluate(async () => {
    const { openDatabase } = await import('/src/storage/database.ts');
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { workbenchDatabaseName } = await import('/src/ui/import/access.ts');
    const name = workbenchDatabaseName();
    const archive = await createInventoryRepository(indexedDB, name).readInventoryArchive();
    const db = await openDatabase(indexedDB, name);
    try {
      const drafts = await new Promise((resolve, reject) => {
        const tx = db.transaction('drafts'), store = tx.objectStore('drafts'), data = {};
        for (const key of ['current', 'before-restore', 'restore-pending']) {
          const request = store.get(key);
          request.onsuccess = () => { data[key] = request.result ?? null; };
        }
        tx.oncomplete = () => resolve(data);
        tx.onabort = () => reject(tx.error);
      });
      return {
        archive, drafts, databases: (await indexedDB.databases()).map(entry => entry.name).sort(),
        local: Object.fromEntries(Object.keys(localStorage).filter(key => !key.startsWith('labstoich.import-ui')).map(key => [key, localStorage.getItem(key)])),
      };
    } finally { db.close(); }
  });
}

async function addTargetBottle(page, id, expected) {
  return page.evaluate(async ({ id, expected }) => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { workbenchDatabaseName, isolatedInventoryWritesAllowed } = await import('/src/ui/import/access.ts');
    const { bottle } = await import('/tests/storage/inventory-fixtures.ts');
    if (!isolatedInventoryWritesAllowed()) throw new Error('隔离写入门禁关闭');
    const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
    try { return { revision: await repo.addInventoryItem(bottle(id, null, '合成目标位置'), expected ?? await repo.getInventoryRevision()) }; }
    catch (error) { return { code: error.code, message: error.message }; }
  }, { id, expected });
}

async function patchFault(page, kind) {
  await page.evaluate(kind => {
    const add = IDBObjectStore.prototype.add, put = IDBObjectStore.prototype.put, set = Storage.prototype.setItem;
    let firstOrigin, itemCount = 0;
    IDBObjectStore.prototype.add = function (record, key) {
      if (kind === 'quota' && this.name === 'inventoryItems' && ++itemCount === 2) {
        throw new DOMException('注入合成配额不足', 'QuotaExceededError');
      }
      if (kind === 'constraint' && this.name === 'importOrigins') {
        if (firstOrigin) return add.call(this, firstOrigin, key);
        firstOrigin = record;
      }
      return add.call(this, record, key);
    };
    IDBObjectStore.prototype.put = function (record, key) {
      const request = put.call(this, record, key);
      if (kind === 'abort' && this.name === 'drafts' && key === 'restore-pending') {
        request.addEventListener('success', () => this.transaction.abort());
      }
      return request;
    };
    Storage.prototype.setItem = function (key, value) {
      if (kind === 'journal' && key === 'labstoich.ui.preferences.v1') throw new Error('注入侧栏同步失败');
      return set.call(this, key, value);
    };
    window.clearBackupFault = () => {
      IDBObjectStore.prototype.add = add;
      IDBObjectStore.prototype.put = put;
      Storage.prototype.setItem = set;
    };
  }, kind);
}

async function enterImportPreview(page) {
  if (!(await page.locator('#toolbox-menu').evaluate(element => element.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator('#btn-import').click();
  const wizard = page.locator('#import-root [role=dialog]');
  await wizard.locator('[data-action="switch-detailed"]').click();
  await wizard.locator('#wizard-file').setInputFiles({ name: 'synthetic-stale.csv', mimeType: 'text/csv', buffer: Buffer.from('名称,瓶号\n合成待导入,0100') });
  await wizard.getByText(/解析完成/).waitFor();
  for (let i = 0; i < 3; i++) await wizard.locator('[data-action="next"]').click();
  await wizard.locator('.preview-row').waitFor();
}

async function roundTrip(browser, isolatedUrl, ordinaryUrl) {
  const errors = [], requests = [];
  const source = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  const target = await browser.newContext({ acceptDownloads: true, viewport: { width: 1366, height: 768 } });
  for (const context of [source, target]) {
    context.on('page', page => page.on('pageerror', error => errors.push(String(error))));
    context.on('request', request => requests.push(request.url()));
  }
  const checks = [];
  try {
    const sentinel = await target.newPage();
    await goto(sentinel, ordinaryUrl);
    await sentinel.locator('#reaction-name').fill('合成独立 Origin 标记');
    await saved(sentinel);
    const formalBefore = await readState(sentinel);
    const from = await source.newPage();
    await goto(from, isolatedUrl);
    const empty = await download(from);
    assert.equal(JSON.parse(empty).data.inventory.items.length, 0);
    const seed = await browserFixture(from, 'seedRoundTrip');
    const locations = await browserFixture(from, 'verifyLocations');
    assert.ok(locations.conflicts > 0);
    assert.deepEqual(locations.bottles.map(item => item.bottle), ['0001', '0002', '0009']);
    assert.deepEqual(locations.bottles.slice(0, 2).map(item => item.location), ['合成位置 A', '合成位置 B']);
    assert.deepEqual(locations.unlinked, [null]);
    assert.equal(locations.unconfirmed[0].location, null);
    assert.equal(locations.sources[0].fileName, '合成往返.xlsx');
    assert.equal(locations.sources[0].origin.sheetName, '合成主库');
    assert.equal(locations.sources[0].origin.rowNumber, 3);
    assert.ok(locations.sources[0].origin.fields.some(field => field.columnIndex === 4 && field.raw === '0001'));
    assert.ok(seed.archive.densityBindings.length >= 1);
    assert.ok(seed.archive.batches.some(batch => batch.commit));
    const concurrent = await browserFixture(from, 'exerciseConcurrentSnapshot');
    assert.deepEqual(concurrent, { before: concurrent.before, after: concurrent.before + 1, observed: concurrent.before, hasConcurrentBottle: false });
    checks.push('空库存完整导出，真实 XLSX 合成导入生成回执，两个事务的读取快照不混入并发新瓶');

    await from.locator('#reaction-name').fill('合成往返反应');
    await selectColumnPreset(from, 'solution');
    await from.evaluate(async () => {
      const { updateRow } = await import('/src/ui/model.ts');
      updateRow('r2', { name: '合成化合物', cas: '64-17-5', purity: null, purityKind: 'unknown', rawInputs: { purity: '', eq: '1.10' } });
      updateRow('r3', { name: '合成未知', rawInputs: { mw: '12.' } });
      updateRow('r4', { name: '合成工作表建议试剂', actualVolumeUL: 0, rawInputs: { mw: '非法合成输入' } });
    });
    await saved(from);
    const sidebar = from.locator('#btn-toggle-search');
    if ((await sidebar.getAttribute('aria-expanded')) === 'true') await sidebar.click();
    const legacy = await download(from, false);
    const doseBefore = await from.locator('tr[data-row="r2"] td[data-col="dose"]').textContent();
    await source.setOffline(true);
    const full = await download(from);
    await source.setOffline(false);
    const envelope = JSON.parse(full);
    assert.equal(envelope.formatVersion, 5);
    assert.equal(envelope.data.workspace.head.activeId, envelope.data.reaction.reactionId);
    assert.equal(envelope.kind, 'full');
    assert.match(envelope.integrity.digest, /^[a-f0-9]{64}$/);
    assert.equal(envelope.data.reaction.reagents[1].purity, null);
    assert.equal(envelope.data.reaction.reagents[1].rawInputs.purity, '');
    assert.equal(envelope.data.reaction.reagents[2].rawInputs.mw, '12.');
    assert.equal(envelope.data.reaction.reagents[3].actualVolumeUL, 0);
    assert.equal(envelope.data.preferences.searchCollapsed, true);
    assert.deepEqual(envelope.data.inventory, (await readState(from)).archive);
    await fs.writeFile(path.join(out, 'synthetic-roundtrip.json'), full);
    checks.push('工作台真实下载保存原始输入、空纯度、带来源全库与布局，已加载页面断网仍可导出');

    let page = await target.newPage();
    await goto(page, isolatedUrl);
    const emptyTarget = await readState(page);
    assert.deepEqual(emptyTarget.databases, ['labstoich-import-ui-test-v2']);
    await choose(page, full);
    await preview(page).waitFor();
    assert.match(await page.locator('#backup-summary').innerText(), /完整备份[\s\S]*全部本地库存[\s\S]*当前库存/);
    assert.equal(await page.locator('#backup-confirm').isDisabled(), true);
    assert.equal(await page.locator('#backup-ack').isChecked(), false);
    await page.locator('#backup-confirm').dispatchEvent('click');
    assert.deepEqual(await readState(page), emptyTarget);
    await page.screenshot({ path: path.join(out, 'synthetic-preview.png') });
    await confirm(page);
    await waitText(page, '#backup-status', '完整备份恢复成功');
    await waitText(page, '#search-count', envelope.data.inventory.items.length + ' 瓶');
    let restored = await readState(page);
    assert.deepEqual(archiveWithoutRevision(restored.archive), archiveWithoutRevision(envelope.data.inventory));
    assert.ok(restored.archive.inventoryRevision > envelope.data.inventory.inventoryRevision);
    assert.deepEqual(restored.drafts.current.reagents, envelope.data.reaction.reagents);
    assert.equal(restored.drafts['restore-pending'], null);
    await assertColumnPreset(page, 'solution');
    assert.equal(await page.locator('#btn-toggle-search').getAttribute('aria-expanded'), 'false');
    assert.equal(await page.locator('tr[data-row="r2"] td[data-col="dose"]').textContent(), doseBefore);
    assert.deepEqual(await browserFixture(page, 'verifyLocations'), locations);
    const receipt = await browserFixture(page, 'verifyReceipt', seed.request);
    assert.equal(receipt.receipt.batchId, seed.receipt.batchId);
    assert.equal(receipt.retry.status, 'already-imported');
    assert.equal(receipt.mismatch.status, 'failed');
    assert.equal(receipt.mismatch.code, 'request-conflict');
    assert.equal(receipt.mismatchDuringPreparation.code, 'request-conflict');
    assert.equal(receipt.unchanged, true);
    checks.push('空库预览无写入，确认后逐表核对、复算、位置与 Excel 行列恢复，原请求幂等且不同计划被拒');

    await page.locator('#btn-query-locations').click();
    await waitText(page, '#locator-results', '合成位置 A');
    await waitText(page, '#locator-results', '合成位置 B');
    await waitText(page, '#locator-results', '未确认位置建议');
    await page.locator('[data-locator-origin]').first().locator('summary').click();
    await waitText(page, '#locator-results', '合成往返.xlsx');
    await page.reload();
    await saved(page);
    assert.deepEqual((await readState(page)).archive, restored.archive);
    assert.equal(await page.locator('#reaction-name').inputValue(), '合成往返反应');
    await choose(page, legacy);
    await preview(page).waitFor();
    assert.match(await page.locator('#backup-summary').innerText(), /旧版反应备份[\s\S]*当前库存保留/);
    await confirm(page, false);
    assert.deepEqual((await readState(page)).archive, restored.archive);
    checks.push('实际库存定位、来源展开、刷新、旧版恢复均通过，库存未被 v1 清空');

    assert.ok((await addTargetBottle(page, 'synthetic-target-only')).revision);
    const beforeFailures = await readState(page);
    for (const [fault, message] of [['quota', '空间不足'], ['constraint', '已存在'], ['abort', '事务未完成']]) {
      await patchFault(page, fault);
      await choose(page, full);
      await preview(page).waitFor();
      await page.locator('#backup-ack').check();
      await page.locator('#backup-confirm').click();
      await waitText(page, '#backup-error', message);
      assert.deepEqual(await readState(page), beforeFailures);
      await page.locator('#backup-cancel').click();
      await page.evaluate(() => window.clearBackupFault());
    }
    await choose(page, full.replace('合成往返反应', '合成损坏字节'));
    await waitText(page, '#backup-status', 'SHA-256');
    assert.equal(await preview(page).isVisible(), false);
    assert.deepEqual(await readState(page), beforeFailures);
    checks.push('配额异常注入、原生来源唯一约束、显式事务中止及坏摘要均保留完整旧库存、草稿和辅助存储');

    const other = await target.newPage();
    await goto(other, isolatedUrl);
    await waitText(other, '#save-status', '其他页面正在编辑');
    await other.locator('#reaction-name').fill('合成只读标签页编辑');
    await other.locator('#btn-toggle-search').click();
    assert.deepEqual(await readState(page), beforeFailures);
    await choose(page, full);
    await preview(page).waitFor();
    const revision = beforeFailures.archive.inventoryRevision;
    assert.equal((await addTargetBottle(other, 'synthetic-other-page')).revision, revision + 1);
    const raced = await readState(page);
    await page.locator('#backup-ack').check();
    await page.locator('#backup-confirm').click();
    await waitText(page, '#backup-error', '库存修订已变化');
    assert.deepEqual(await readState(page), raced);
    await page.locator('#backup-cancel').click();

    await choose(page, full);
    await preview(page).waitFor();
    await other.evaluate(() => localStorage.setItem('labstoich.ui.preferences.v1', '{"version":1,"searchCollapsed":false}'));
    const localRace = await readState(page);
    if (localRace.local['labstoich.ui.preferences.v1'] === raced.local['labstoich.ui.preferences.v1']) {
      await other.evaluate(() => localStorage.setItem('labstoich.ui.preferences.v1', '{"version":1,"searchCollapsed":true}'));
    }
    await page.locator('#backup-ack').check();
    await page.locator('#backup-confirm').click();
    await waitText(page, '#backup-error', '草稿或布局已变更');
    assert.deepEqual((await readState(page)).archive, raced.archive);
    await page.locator('#backup-cancel').click();

    await other.locator('#btn-query-locations').click();
    await waitText(other, '#locator-status', '找到');
    const watcher = await target.newPage();
    await goto(watcher, isolatedUrl);
    await enterImportPreview(watcher);
    await choose(page, empty);
    await preview(page).waitFor();
    await confirm(page);
    await waitText(other, '#locator-status', '没有可查询的库存');
    await waitText(other, '#search-count', '0 瓶');
    await waitText(watcher, '#import-root', '旧预览和本次人工决定已失效');
    assert.equal((await addTargetBottle(other, 'synthetic-stale-write', revision)).code, 'stale-revision');
    assert.equal((await readState(page)).archive.items.length, 0);
    checks.push('跨标签页库存和辅助状态冲突阻止过期恢复，替换成功后其他标签页的检索与导入预览失效');

    await patchFault(page, 'journal');
    await page.evaluate(() => { BroadcastChannel.prototype.postMessage = () => {}; });
    await choose(page, full);
    await preview(page).waitFor();
    await confirm(page);
    await waitText(page, '#backup-status', '数据已恢复，但本地辅助日志同步未完成');
    const pending = await readState(page);
    assert.deepEqual(archiveWithoutRevision(pending.archive), archiveWithoutRevision(envelope.data.inventory));
    assert.equal(pending.drafts['restore-pending'].inventoryRevision, pending.archive.inventoryRevision);
    assert.match((await addTargetBottle(other, 'synthetic-pending-write')).message, /尚待同步/);
    await page.close();
    await other.bringToFront();
    await waitText(other, '#search-count', envelope.data.inventory.items.length + ' 瓶');
    page = await target.newPage();
    await goto(page, isolatedUrl);
    await saved(page);
    restored = await readState(page);
    assert.equal(restored.drafts['restore-pending'], null);
    assert.equal(restored.archive.inventoryRevision, pending.archive.inventoryRevision);
    assert.deepEqual(restored.drafts.current.reagents, envelope.data.reaction.reagents);
    assert.equal(await page.locator('#btn-toggle-search').getAttribute('aria-expanded'), 'false');
    assert.deepEqual(await readState(sentinel), formalBefore);
    assert.deepEqual(restored.databases, ['labstoich-import-ui-test-v2']);
    assert.deepEqual(errors, []);
    assert.equal(requests.every(url => [isolatedUrl, ordinaryUrl].includes(new URL(url).origin)), true);
    checks.push('辅助同步失败留检查点，其他写入被阻止，通知缺失时修订轮询刷新库存，关闭重开重放，独立 Origin 保持原样');
    return { checks, full };
  } finally { await target.close(); await source.close(); }
}

async function gate(browser, url, full) {
  const page = await browser.newPage({ acceptDownloads: true });
  try {
    await goto(page, url + '?import-ui-test=true');
    await choose(page, full);
    await preview(page).waitFor();
    assert.equal(await page.locator('#backup-ack').isVisible(), false);
    assert.equal(await page.locator('#backup-confirm').isDisabled(), true);
    assert.match(await page.locator('#backup-summary').innerText(), /当前地址仅可预览[\s\S]*127\.0\.0\.1:4173/);
    await page.locator('#backup-confirm').dispatchEvent('click');
    assert.equal(await preview(page).isVisible(), true);
    const count = await page.evaluate(() => new Promise((resolve, reject) => {
      const open = indexedDB.open('labstoich-reactions');
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result, tx = db.transaction('inventoryItems');
        const items = tx.objectStore('inventoryItems').count();
        tx.oncomplete = () => { db.close(); resolve(items.result); };
      };
    }));
    assert.equal(count, 0);
    await page.locator('#backup-cancel').click();
    assert.equal(JSON.parse(await download(page)).data.inventory.items.length, 0);
    return true;
  } finally { await page.context().close(); }
}

async function server(vite, mode, work) {
  const options = { host: '127.0.0.1', port: 0, strictPort: true };
  const instance = mode === 'production' ? await vite.preview({ preview: options }) : await vite.createServer({ mode, server: options });
  if (mode !== 'production') await instance.listen();
  try {
    const address = instance.httpServer.address();
    assert.equal(address.address, '127.0.0.1');
    return await work('http://127.0.0.1:' + address.port);
  } finally { await instance.close(); }
}

(async () => {
  await fs.mkdir(out, { recursive: true });
  const vite = await import('vite');
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  try {
    const report = await server(vite, 'development', ordinary => server(vite, 'import-ui-test', async isolated => {
      const { full, checks } = await roundTrip(browser, isolated, ordinary);
      const page = await browser.newPage();
      try {
        await goto(page, isolated);
        const performance = [];
        for (const size of [400, 3000, 12000]) {
          const sample = await browserFixture(page, 'measureFullBackup', size);
          console.log(JSON.stringify(sample));
          performance.push(sample);
        }
        return { chrome: browser.version(), checks, performance, developmentGate: await gate(browser, ordinary, full),
          productionGate: await server(vite, 'production', production => gate(browser, production, full)) };
      } finally { await page.context().close(); }
    }));
    await fs.writeFile(path.join(out, 'report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
