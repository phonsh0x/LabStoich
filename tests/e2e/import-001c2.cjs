/* 原生 Chrome 端到端，随机本地端口和隔离上下文，只使用合成源文件。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

async function exercise(context, localhost) {
  const url = localhost + '/tests/storage/browser.html';
  const checks = [], errors = [], external = [];
  const localHost = new URL(localhost).host;
  const watch = address => {
    const parsed = new URL(address);
    if (['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol) && parsed.host !== localHost) external.push(address);
  };
  context.on('request', request => watch(request.url()));
  context.on('page', page => {
    page.on('pageerror', error => errors.push(error.message));
    page.on('websocket', socket => watch(socket.url()));
  });
  await context.route('**/*', route => {
    const parsed = new URL(route.request().url());
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.host !== localHost ? route.abort() : route.continue();
  });
  const page = await context.newPage();
  await page.goto(url);
  const seeded = await page.evaluate(async () => {
    const fixture = await import('/tests/storage/inventory-browser.ts');
    await fixture.seedLegacyWorkbench();
    return fixture.inspectMigration();
  });
  const pendingWrite = await page.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { compound } = await import('/tests/storage/inventory-fixtures.ts');
    try { await createInventoryRepository(indexedDB).addCompound(compound('known', '64-17-5'), 0); return 'unexpected-success'; }
    catch (error) { return error.code; }
  });
  assert.equal(pendingWrite, 'transaction-failed', '待恢复期间不得开始C2库存写入');
  const initial = await page.evaluate(async () => {
    const { indexedDbStore } = await import('/src/storage/reaction-draft.ts');
    const { LAYOUT_STORAGE_KEY } = await import('/src/ui/model.ts');
    await indexedDbStore(indexedDB).recover(localStorage, LAYOUT_STORAGE_KEY);
    return (await import('/tests/storage/inventory-browser.ts')).inspectMigration();
  });
  assert.deepEqual(initial, { ...seeded, drafts: [seeded.drafts[0], seeded.drafts[1], undefined] }, '合法旧标记重放只清理标记，草稿、检查点与辅助状态保持');
  const request = await page.evaluate(async () => (await import('/tests/import/commit-browser.ts')).prepareXlsx());
  const before = await page.evaluate(async () => {
    const { createImportCommitService } = await import('/src/import/commit-import.ts');
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const repo = createInventoryRepository(indexedDB);
    return { receipt: await createImportCommitService(repo).getImportCommitResult('fixture-real-xlsx'), snapshot: await repo.getSnapshot() };
  });
  assert.equal(before.receipt, null);
  assert.equal(before.snapshot.inventoryRevision, 1);
  assert.deepEqual(before.snapshot.items, []);
  checks.push('合成多表 XLSX 经 Worker 解析、映射、预览与正式确认，取消准备后无写入');

  const result = await page.evaluate(async request => {
    const { createImportCommitService } = await import('/src/import/commit-import.ts');
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    return createImportCommitService(createInventoryRepository(indexedDB)).commitImport(request);
  }, request);
  assert.equal(result.status, 'committed', JSON.stringify(result));
  assert.deepEqual(result.counts, { compounds: 1, items: 4, origins: 7, skipped: 2 });
  assert.equal(result.inventoryRevisionBefore, 1);
  assert.equal(result.inventoryRevisionAfter, 2);
  await page.close();

  const reopened = await context.newPage();
  await reopened.goto(url);
  const persisted = await reopened.evaluate(async request => {
    const { createImportCommitService } = await import('/src/import/commit-import.ts');
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { inspectMigration } = await import('/tests/storage/inventory-browser.ts');
    const repo = createInventoryRepository(indexedDB);
    const service = createImportCommitService(repo);
    return {
      original: await service.getImportCommitResult(request.requestId),
      repeated: await service.commitImport(request),
      conflict: await service.commitImport({ ...request, decisions: request.decisions.slice(1) }),
      archive: await repo.readInventoryArchive(), integrity: await repo.checkInventoryIntegrity(), drafts: await inspectMigration(),
    };
  }, request);
  assert.deepEqual(persisted.original, { ...result, status: 'already-imported' });
  assert.deepEqual(persisted.repeated, persisted.original);
  assert.equal(persisted.conflict.code, 'request-conflict');
  assert.equal(persisted.archive.batches.length, 1);
  assert.equal(persisted.archive.origins.length, 7);
  assert.deepEqual(persisted.archive.items.map(item => item.location.rawText).sort(), ['合成位置 A', '合成位置 B', '合成位置 C', '合成位置 D']);
  assert.deepEqual(persisted.archive.items.filter(item => item.compoundId === 'known').map(item => item.purity.value).sort(), [97, 98.5]);
  assert.ok(persisted.archive.items.filter(item => item.compoundId === 'known').every(item => item.purity.kind === 'hplc-area-percent'));
  assert.deepEqual(persisted.archive.densityBindings.map(binding => binding.bottleDensity.referenceTemperatureC).sort(), [20, 25]);
  assert.ok(persisted.archive.densityBindings.every(binding => binding.bottleDensity.verificationStatus === 'unverified'));
  assert.deepEqual(persisted.archive.densityReferences, []);
  const invalidMw = persisted.archive.origins.find(origin => origin.sheetName === '合成次库' && origin.rowNumber === 2 && origin.entityType === 'inventory-item')
    .fields.find(field => field.target === 'averageMolarMass');
  assert.equal(invalidMw.columnIndex, 3);
  assert.equal(invalidMw.raw, '不能作为数值');
  assert.equal(invalidMw.decision, 'discarded');
  assert.equal(persisted.integrity, 2);
  assert.deepEqual(initial, persisted.drafts);
  checks.push('关页重开可查原回执、四个独立瓶与原始来源，草稿和恢复日志保留');
  checks.push('重复请求复用原回执，变更同请求内容拒绝');

  const cases = [['item', 'quota-exceeded'], ['origins', 'entity-id-conflict'], ['abort', 'transaction-failed'],
    ['collision', 'entity-id-conflict'], ['stale', 'stale-inventory-revision']];
  for (const [kind, expected] of cases) {
    const evidence = await reopened.evaluate(async kind => (await import('/tests/import/commit-browser.ts')).exerciseRollback(kind), kind);
    assert.equal(evidence.result.code, expected, JSON.stringify(evidence.result));
    assert.equal(evidence.unchanged, kind !== 'stale');
  }
  checks.push('库存项配额、来源唯一冲突、正式 ID 冲突和提交前中止均回滚');
  checks.push('写入前插入独立库存事务时，原生事务拒绝陈旧修订并保留他人写入');

  const peer = await context.newPage();
  await peer.goto(url);
  const raceDb = 'fixture-c2-cross-tab';
  const racing = await reopened.evaluate(async name => (await import('/tests/import/commit-browser.ts')).prepareRace(name), raceDb);
  let arrivals = 0, release;
  const gate = new Promise(resolve => { release = resolve; });
  const timer = setTimeout(() => release(), 5000);
  await context.exposeFunction('fixtureWaitAtWrite', () => {
    if (++arrivals === 2) release();
    return gate;
  });
  let race;
  try {
    race = await Promise.all([reopened, peer].map(tab => tab.evaluate(async ({ request, name }) => {
      const { createImportCommitService } = await import('/src/import/commit-import.ts');
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const repo = createInventoryRepository(indexedDB, name);
      const service = createImportCommitService({ ...repo, writeInventory: async plan => {
        await window.fixtureWaitAtWrite();
        return repo.writeInventory(plan);
      } });
      return service.commitImport(request);
    }, { request: racing, name: raceDb })));
  } finally { clearTimeout(timer); }
  assert.equal(arrivals, 2);
  assert.deepEqual(race.map(entry => entry.status).sort(), ['already-imported', 'committed']);
  assert.deepEqual({ ...race[0], status: 'committed' }, { ...race[1], status: 'committed' });
  const raceArchive = await peer.evaluate(async name => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    return createInventoryRepository(indexedDB, name).readInventoryArchive();
  }, raceDb);
  assert.equal(raceArchive.items.length, 2);
  assert.equal(raceArchive.batches.length, 1);
  assert.equal(raceArchive.inventoryRevision, 1);
  checks.push('两个标签页同时抵达真实写事务，只有一批落库，两页取得同一回执');

  const performance = await reopened.evaluate(async () => (await import('/tests/import/commit-browser.ts')).measureCommit());
  assert.deepEqual(external, []);
  assert.deepEqual(errors, []);
  checks.push('全程无外部 HTTP 或 WebSocket 请求');
  return { checks, performance, externalRequests: external.length, errors };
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
      const context = await browser.newContext();
      const report = { browser: browser.version(), ...await exercise(context, 'http://127.0.0.1:' + address.port) };
      fs.mkdirSync('test-results/import-001c2', { recursive: true });
      fs.writeFileSync('test-results/import-001c2/report.json', JSON.stringify(report, null, 2));
      console.log(JSON.stringify(report, null, 2));
    } finally { await browser.close(); }
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
