/* 原生 IndexedDB 验收，只使用新 Chrome context 和随机本地测试端口。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

async function exercise(context, url) {
  const checks = [], errors = [];
  context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
  const harnessUrl = url + '/tests/storage/browser.html';
  const page = await context.newPage(), peer = await context.newPage();
  await Promise.all([page.goto(harnessUrl), peer.goto(harnessUrl)]);
  const legacy = await page.evaluate(async () => (await import('/tests/storage/inventory-browser.ts')).seedLegacyWorkbench());
  const migrated = await page.evaluate(async () => (await import('/tests/storage/inventory-browser.ts')).inspectMigration());
  assert.equal(migrated.version, 4);
  assert.deepEqual(migrated.stores, ['compounds', 'densityReferences', 'drafts', 'importBatches', 'importOrigins', 'inventoryDensityBindings', 'inventoryItems', 'inventoryMeta', 'reactionRecords', 'reactionWorkspace', 'synthesisRoutes']);
  assert.deepEqual(migrated.drafts, [legacy.draft, legacy.checkpoint, legacy.pending]);
  assert.equal(migrated.layoutText, legacy.layoutText);
  assert.equal(migrated.journalText, legacy.journalText);
  checks.push('v1 草稿三个键、草稿版本与反应 ID、行顺序、基准、纯度和密度来源、布局和日志完整迁移');

  await page.evaluate(async () => (await import('/tests/storage/inventory-browser.ts')).exerciseSchemaFailure());
  checks.push('原生 schema 升级中止保持 v1 和原草稿');

  await page.evaluate(async () => {
    const { openNative, updateDrafts } = await import('/tests/storage/inventory-browser.ts');
    window.legacyConnection = await openNative('fixture-blocked', 1);
    await updateDrafts(window.legacyConnection, [['current', '合成数据']]);
    window.versionChangeSeen = false;
    window.legacyConnection.onversionchange = () => { window.versionChangeSeen = true; };
  });
  const blocked = await peer.evaluate(async () => {
    const { openDatabase } = await import('/src/storage/database.ts');
    return openDatabase(indexedDB, 'fixture-blocked').then(
      db => { db.close(); return null; }, error => ({ code: error.code, message: error.message }),
    );
  });
  assert.equal(blocked.code, 'blocked');
  assert.match(blocked.message, /关闭旧 LabStoich 标签页/);
  assert.equal(await page.evaluate(() => window.versionChangeSeen), true);
  await page.evaluate(() => window.legacyConnection.close());
  assert.equal(await peer.evaluate(async () => {
    const { openNative } = await import('/tests/storage/inventory-browser.ts');
    const database = await openNative('fixture-blocked', 1);
    const version = database.version;
    database.close();
    return version;
  }), 1, '已向用户报告失败的升级请求不可在旧页关闭后悄悄成功');
  const afterRetry = await peer.evaluate(async () => {
    const { openDatabase } = await import('/src/storage/database.ts');
    const { readDraftKeys } = await import('/tests/storage/inventory-browser.ts');
    const db = await openDatabase(indexedDB, 'fixture-blocked');
    try { return { version: db.version, draft: (await readDraftKeys(db))[0] }; } finally { db.close(); }
  });
  assert.deepEqual(afterRetry, { version: 4, draft: '合成数据' });
  checks.push('多标签页阻塞提供提示，旧连接关闭后显式重试成功');

  await page.evaluate(async () => {
    const { openDatabase } = await import('/src/storage/database.ts');
    window.upgradeConnection = await openDatabase(indexedDB, 'fixture-future');
  });
  const future = await peer.evaluate(async () => {
    const { openDatabase } = await import('/src/storage/database.ts');
    const { openNative } = await import('/tests/storage/inventory-browser.ts');
    const futureDatabase = await openNative('fixture-future', 5);
    const version = futureDatabase.version;
    const inventoryPreserved = futureDatabase.objectStoreNames.contains('inventoryItems');
    futureDatabase.close();
    const incompatible = await openDatabase(indexedDB, 'fixture-future').then(
      db => { db.close(); return null; }, error => ({ code: error.code, message: error.message }),
    );
    return { version, inventoryPreserved, incompatible };
  });
  assert.equal(future.version, 5);
  assert.equal(future.inventoryPreserved, true);
  assert.equal(future.incompatible.code, 'incompatible');
  assert.match(future.incompatible.message, /更新/);
  assert.equal(await page.evaluate(() => {
    try { window.upgradeConnection.transaction('drafts'); return false; }
    catch (error) { return error.name === 'InvalidStateError'; }
  }), true);
  checks.push('versionchange 关闭连接并保留更高版本，旧客户端遇到不兼容版本提示更新');

  const fixture = await peer.evaluate(async () => (await import('/tests/storage/inventory-browser.ts')).exerciseRepository());
  checks.push('v2 仓储 CRUD、未知/未关联、同 CAS 多瓶、密度、来源、批次、重复约束与原生事务回滚');
  const writers = await Promise.all([page, peer].map((tab, index) => tab.evaluate(async ({ fixture, index }) => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { compound } = await import('/tests/storage/inventory-fixtures.ts');
    try { return await createInventoryRepository(indexedDB, fixture.database).addCompound(compound('tab-' + index), fixture.revision); }
    catch (error) { return error.code; }
  }, { fixture, index })));
  assert.deepEqual(new Set(writers), new Set([fixture.revision + 1, 'stale-revision']));
  checks.push('跨标签页竞争时一个事务提交，另一个以陈旧修订拒绝');

  await peer.reload();
  const reread = tab => tab.evaluate(async fixture => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const repo = createInventoryRepository(indexedDB, fixture.database);
    return { revision: await repo.checkInventoryIntegrity(), itemId: (await repo.getItemsByBatch(fixture.batchId))[0].inventoryItemId };
  }, fixture);
  assert.deepEqual(await reread(peer), { revision: fixture.revision + 1, itemId: fixture.item });
  await peer.close();
  const reopened = await context.newPage();
  await reopened.goto(harnessUrl);
  assert.deepEqual(await reread(reopened), { revision: fixture.revision + 1, itemId: fixture.item });
  checks.push('库存刷新、关页并重开均可重新读取');

  const retiring = await context.newPage();
  await retiring.goto(harnessUrl);
  let markDispatched;
  const dispatched = new Promise(resolve => { markDispatched = resolve; });
  await retiring.exposeFunction('fixtureReportWriteDispatched', markDispatched);
  await retiring.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { batchPlan } = await import('/tests/storage/inventory-fixtures.ts');
    const plan = batchPlan('closing', 0);
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function (...args) {
      const request = add.apply(this, args);
      if (this.name === 'inventoryItems') void window.fixtureReportWriteDispatched();
      return request;
    };
    void createInventoryRepository(indexedDB, 'fixture-close-during-write').writeInventory(plan).catch(() => {});
  });
  let dispatchTimeout;
  try {
    await Promise.race([dispatched, new Promise((_, reject) => { dispatchTimeout = setTimeout(() => reject(Error('库存写入测试未进入事务')), 5000); })]);
  } finally { clearTimeout(dispatchTimeout); await retiring.close(); }
  const closeOutcome = await reopened.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const repo = createInventoryRepository(indexedDB, 'fixture-close-during-write');
    const archive = await repo.readInventoryArchive();
    const complete = archive.inventoryRevision === 1;
    return { revision: await repo.checkInventoryIntegrity(), compound: archive.compounds.length > 0, item: archive.items.length > 0,
      batch: archive.batches.length > 0, origins: archive.origins.length, complete };
  });
  const committed = closeOutcome.complete;
  assert.deepEqual(closeOutcome, { revision: committed ? 1 : 0, compound: committed, item: committed,
    batch: committed, origins: committed ? 2 : 0, complete: committed });
  checks.push('有请求进入事务后关页，重开可核对完整提交或完整回滚');


  const pendingWrite = await page.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { compound } = await import('/tests/storage/inventory-fixtures.ts');
    const repository = createInventoryRepository(indexedDB);
    try { await repository.addCompound(compound('legacy-workbench-synthetic-inventory'), 0); return 'unexpected-success'; }
    catch (error) { return error.code; }
  });
  assert.equal(pendingWrite, 'transaction-failed', '旧版待恢复标记也必须阻止新库存写入');
  await page.goto(url);
  const saved = () => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
  const name = page.locator('#reaction-name');
  const workbench = () => page.evaluate(async () => {
    const { state } = await import('/src/ui/model.ts');
    return { name: state.reactionName, baseline: state.baseReagentId, rows: state.rows, layout: state.layout };
  });
  await saved();
  const recovered = await workbench();
  assert.deepEqual(recovered, { name: legacy.draft.reactionName, baseline: legacy.draft.baselineReagentId, rows: legacy.draft.reagents, layout: legacy.layout });
  const base = legacy.draft.baselineReagentId, target = legacy.draft.reagents[0].id;
  const value = (id, column) => page.locator('tr[data-row="' + id + '"] td[data-col="' + column + '"] .q-value').innerText();
  assert.equal(await value(base, 'mmol'), '0.500');
  assert.equal(await value(target, 'mmol'), '0.550');
  assert.equal(await value(target, 'dose'), '68.75');
  assert.equal((await page.evaluate(async () => (await import('/tests/storage/inventory-browser.ts')).inspectMigration())).drafts[2], undefined);
  await page.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { compound } = await import('/tests/storage/inventory-fixtures.ts');
    await createInventoryRepository(indexedDB).addCompound(compound('legacy-workbench-synthetic-inventory'), 0);
  });
  await name.fill('合成迁移后自动保存');
  await saved();
  await page.reload();
  await saved();
  assert.equal(await name.inputValue(), '合成迁移后自动保存');
  checks.push('正式工作台重放迁移标记，重算投料，自动保存刷新后保留');

  await page.locator('#toolbox-menu > summary').click();
  const waitingDownload = page.waitForEvent('download');
  await page.locator('#btn-backup-export').click();
  const download = await waitingDownload;
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const backup = Buffer.concat(chunks);
  const exported = JSON.parse(backup.toString('utf8'));
  assert.equal(exported.formatVersion, 1);
  assert.equal(exported.data.reaction.reactionId, legacy.draft.reactionId);
  assert.deepEqual(Object.keys(exported.data).sort(), ['layout', 'reaction']);
  await name.fill('合成备份前修改');
  await saved();
  await page.locator('#backup-file').setInputFiles({ name: 'fixture.json', mimeType: 'application/json', buffer: backup });
  await page.locator('#backup-confirm').click();
  await page.waitForFunction(() => !document.querySelector('#backup-preview').open);
  await page.reload();
  await saved();
  assert.equal(await name.inputValue(), '合成迁移后自动保存');
  assert.equal(await page.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const repo = createInventoryRepository(indexedDB);
    const snapshot = await repo.getSnapshot();
    return snapshot.inventoryRevision === 1 && snapshot.compounds[0]?.compoundId === 'legacy-workbench-synthetic-inventory';
  }), true);
  checks.push('真实备份格式 1 导出、恢复及刷新通过，库存及修订保留');
  const performance = await reopened.evaluate(async () => (await import('/tests/storage/inventory-browser.ts')).inventoryPerformance());
  assert.deepEqual(errors, []);
  return { checks, closeOutcome, performance, errors };
}

(async () => {
  const { createServer } = await import('vite');
  const server = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await server.listen();
  try {
    const address = server.httpServer.address();
    assert.equal(address.address, '127.0.0.1');
    const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
    try {
      const context = await browser.newContext({ acceptDownloads: true });
      const report = { browser: browser.version(), ...await exercise(context, 'http://127.0.0.1:' + address.port) };
      fs.mkdirSync('test-results/import-001c1', { recursive: true });
      fs.writeFileSync('test-results/import-001c1/report.json', JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
    } finally { await browser.close(); }
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
