import { utils, write } from 'xlsx';
import { createImportCommitService } from '../../src/import/commit-import';
import { parseWorkbook } from '../../src/import/parse-workbook';
import type { InventoryItem } from '../../src/inventory/types';
import { createReactionLocator } from '../../src/search/reaction-locator';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import { createFullBackupStorage } from '../../src/storage/full-backup-storage';
import { createInventoryRepository, type ImportRowOrigin, type InventoryRepository, type InventoryWritePlan } from '../../src/storage/inventory-repository';
import { isolatedInventoryWritesAllowed, workbenchDatabaseName } from '../../src/ui/import/access';
import { LAYOUT_STORAGE_KEY } from '../../src/ui/model';
import { PREFERENCES_KEY } from '../../src/ui/preferences';
import { confirmationFor, syntheticSheets } from '../import/commit-fixtures';
import { fullBackupFixture, emptyArchive } from './full-backup-fixtures';
import { batchPlan, bottle, compound, density } from './inventory-fixtures';

function requireIsolated(): void {
  if (!isolatedInventoryWritesAllowed()) throw new Error('此合成夹具只可在隔离测试模式运行');
}

function repo(name = workbenchDatabaseName()): InventoryRepository {
  requireIsolated();
  return createInventoryRepository(indexedDB, name);
}

export async function seedRoundTrip() {
  const repository = repo(), service = createImportCommitService(repository);
  await repository.addCompound(compound('known', '64-17-5'), 0);
  const workbook = utils.book_new();
  for (const { name, rows } of syntheticSheets) utils.book_append_sheet(workbook, utils.aoa_to_sheet(rows), name);
  const bytes = new Uint8Array(write(workbook, { type: 'array', bookType: 'xlsx', compression: true }));
  const parsed = await parseWorkbook(new File([bytes], '合成往返.xlsx'));
  if (parsed.status !== 'success') throw new Error('合成文件读取失败');
  const input = await confirmationFor(parsed.workbook, await repository.getSnapshot(), 'synthetic-full-backup-request');
  const prepared = await service.prepareImportCommit(input);
  if (prepared.status !== 'prepared') throw new Error(JSON.stringify(prepared));
  const receipt = await service.commitImport(prepared.request);
  if (receipt.status !== 'committed') throw new Error(JSON.stringify(receipt));
  const ref = density('synthetic-reference', 'known');
  const manual = bottle('synthetic-manual', 'known');
  const extra: InventoryItem = { ...manual, bottleNumber: '0009',
    dataSources: [{ ...manual.dataSources[0], fields: [...manual.dataSources[0].fields, 'bottleNumber'] }] };
  const conflict = { ...compound('synthetic-cas-conflict', '67-64-1'), preferredName: '合成化合物' };
  const afterManual = await repository.writeInventory({
    expectedInventoryRevision: receipt.inventoryRevisionAfter, addCompounds: [conflict],
    addItems: [extra, bottle('synthetic-conflict-bottle', conflict.compoundId, '合成冲突位置')],
    addDensityReferences: [ref], addDensityBindings: [{ inventoryItemId: extra.inventoryItemId, referenceIds: [ref.id], bottleDensity: null }],
  });
  const unconfirmed = batchPlan('sheet-suggestion', afterManual);
  await repository.writeInventory({ ...unconfirmed,
    addCompounds: [{ ...unconfirmed.addCompounds[0]!, preferredName: '合成工作表建议试剂' }],
    addItems: [{ ...unconfirmed.addItems[0]!, location: null }],
  });
  return { request: prepared.request, receipt, archive: await repository.readInventoryArchive() };
}

export async function verifyReceipt(request: Awaited<ReturnType<typeof seedRoundTrip>>['request']) {
  const repository = repo(), service = createImportCommitService(repository);
  const before = await repository.readInventoryArchive();
  const receipt = await service.getImportCommitResult(request.requestId, request.planFingerprint);
  const retry = await service.commitImport(request);
  const otherPlan = { ...request, selections: request.selections.map(selection => ({ ...selection, laboratoryId: 'synthetic-different-lab' })) };
  const mismatch = await service.commitImport(otherPlan);
  const mismatchDuringPreparation = await service.prepareImportCommit(otherPlan);
  const after = await repository.readInventoryArchive();
  return { receipt, retry, mismatch, mismatchDuringPreparation, unchanged: JSON.stringify(before) === JSON.stringify(after) };
}

export async function verifyLocations() {
  const locator = createReactionLocator(repo());
  const located = await locator.find([
    { id: 'matched', name: '合成化合物', cas: '64-17-5' },
    { id: 'unlinked', name: '合成未知', cas: '' },
    { id: 'suggestion', name: '合成工作表建议试剂', cas: '' },
  ], new AbortController().signal);
  const candidates = located.rows[0]!.candidates;
  const locatedXlsx = candidates.find(candidate => candidate.item.bottleNumber === '0001');
  return {
    bottles: candidates.map(candidate => ({ bottle: candidate.item.bottleNumber, name: candidate.compound?.preferredName,
      cas: candidate.compound?.cas, location: candidate.location })),
    conflicts: located.rows[0]!.conflicts, unlinked: located.rows[1]!.candidates.map(candidate => candidate.item.compoundId),
    unconfirmed: located.rows[2]!.candidates.map(candidate => ({ location: candidate.location, item: candidate.item })),
    sources: locatedXlsx ? await locator.readSources(locatedXlsx, located.revision) : null,
  };
}

export async function exerciseConcurrentSnapshot() {
  const repository = repo();
  const dbName = workbenchDatabaseName();
  const full = createFullBackupStorage(indexedDB, dbName, localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
  const before = await repository.getInventoryRevision();
  const transaction = IDBDatabase.prototype.transaction;
  let write: Promise<number> | undefined;
  try {
    IDBDatabase.prototype.transaction = function (this: IDBDatabase, names, mode, options) {
      const tx = transaction.call(this, names, mode, options);
      if (this.name === dbName && Array.isArray(names) && names.length === 8 && mode === 'readonly') {
        write = repository.addInventoryItem(bottle('synthetic-concurrent', null), before);
      }
      return tx;
    };
    const snapshot = await full.snapshot();
    const after = await write;
    return { before, after, observed: snapshot.inventory.inventoryRevision,
      hasConcurrentBottle: snapshot.inventory.items.some(item => item.inventoryItemId === 'synthetic-concurrent') };
  } finally { IDBDatabase.prototype.transaction = transaction; }
}

function performancePlan(size: number, part: number, revision: number): InventoryWritePlan {
  const plan = batchPlan('perf-' + part, revision);
  const batch = plan.addBatch, sheet = batch.sheets[0]!, source = plan.addOrigins[0]!;
  const c = plan.addCompounds[0]!;
  const ref = density('perf-reference-' + part, c.compoundId);
  const fields = [
    ...source.fields,
    { target: 'bottleNumber', columnIndex: 3, raw: '0000', displayText: '0000', sourceValueText: '0000', value: '0000', unit: null, decision: 'accepted', reason: null },
    { target: 'location', columnIndex: 4, raw: '合成库存区 A', displayText: '合成库存区 A', sourceValueText: null, value: '合成库存区 A', unit: null, decision: 'accepted', reason: null },
    { target: 'notes', columnIndex: 5, raw: '合成来源保留原文与格式', displayText: '合成来源保留原文与格式', sourceValueText: null, value: '合成来源保留原文与格式', unit: null, decision: 'accepted', reason: null },
  ] as const satisfies ImportRowOrigin['fields'];
  const addItems = Array.from({ length: size }, (_, i): InventoryItem & { bottleNumber: string } => {
    const rowNumber = i + 5;
    const base = bottle('perf-item-' + part + '-' + i, i % 4 === 0 ? c.compoundId : null, '合成库存区 A');
    return { ...base, originalImportName: '合成库存样品 ' + i, bottleNumber: String(i).padStart(5, '0'),
      dataSources: [{ ...base.dataSources[0], fields: [...base.dataSources[0].fields, 'bottleNumber'],
        importOrigin: { batchId: batch.batchId, sheetName: source.sheetName, rowNumber } }] };
  });
  const addOrigins = [
    source,
    ...addItems.map((item, i): ImportRowOrigin => ({
      ...source, sourceId: item.dataSources[0]!.sourceId, rowNumber: i + 5, entityType: 'inventory-item', entityId: item.inventoryItemId,
      fields: fields.map(field => field.target === 'bottleNumber' ? { ...field, raw: item.bottleNumber, displayText: item.bottleNumber,
        sourceValueText: item.bottleNumber, value: item.bottleNumber } : field),
    })),
  ];
  return {
    ...plan, addItems, addOrigins,
    addDensityReferences: [ref],
    addDensityBindings: addItems.filter((item, i) => i % 40 === 0 && item.compoundId !== null)
      .map(item => ({ inventoryItemId: item.inventoryItemId, referenceIds: [ref.id], bottleDensity: null })),
    addBatch: {
      ...batch, sheets: [{ ...sheet, selection: { ...sheet.selection, lastDataRow: size + 4 },
        mapping: { ...sheet.mapping, columns: fields.map(({ target, columnIndex }) => ({ target, columnIndex })) } }],
      summary: { ...batch.summary, createdInventoryItemIds: addItems.map(item => item.inventoryItemId) },
      commit: { sessionId: 'synthetic-performance-' + part, inventoryRevisionBefore: revision, inventoryRevisionAfter: revision + 1,
        originCount: addOrigins.length, issues: [], rows: addItems.map((item, i) => ({ sheetId: source.sheetId, rowNumber: i + 5,
          action: 'create-item', inventoryItemId: item.inventoryItemId, compoundId: item.compoundId,
          compoundAction: i === 0 ? 'create-compound' : item.compoundId ? 'link-existing' : 'leave-unlinked',
          acknowledgedIssueCodes: [], independentBottleReason: null })) },
    },
  };
}

export async function measureFullBackup(size: number) {
  requireIsolated();
  const source = 'labstoich-backup-test-source-' + size, target = 'labstoich-backup-test-target-' + size;
  const repository = repo(source);
  // 每批创建一个化合物；关联的其他库存瓶由后续原子写入添加，保留历史回执的合法关联边界。
  const parts = size === 400 ? 4 : size === 3000 ? 12 : 24;
  let revision = 0;
  for (let part = 0; part < parts; part++) {
    const plan = performancePlan(size / parts, part, revision);
    if (!plan.addItems || !plan.addBatch?.commit || !plan.addDensityBindings) throw new Error('性能夹具不完整');
    const items = plan.addItems.map((item, i) => i === 0 ? item : { ...item, compoundId: null });
    const rows = plan.addBatch.commit.rows.map((row, i) => row.action === 'create-item' && i > 0
      ? { ...row, compoundId: null, compoundAction: 'leave-unlinked' as const } : row);
    revision = await repository.writeInventory({ ...plan, addItems: items, addDensityBindings: plan.addDensityBindings.slice(0, 1),
      addBatch: { ...plan.addBatch, commit: { ...plan.addBatch.commit, rows } } });
    const bindings = plan.addDensityBindings.slice(1);
    const updateItems = plan.addItems.filter((item, i) => i > 0 && item.compoundId !== null);
    if (updateItems.length) revision = await repository.writeInventory({ expectedInventoryRevision: revision, updateItems, addDensityBindings: bindings });
  }
  const empty = { getItem: () => null };
  const full = (name: string) => createFullBackupStorage(indexedDB, name, empty, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
  const observerEntries: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => observerEntries.push(...list.getEntries()));
  observer.observe({ entryTypes: ['longtask'] });
  const transaction = IDBDatabase.prototype.transaction;
  let transactionMs = 0;
  IDBDatabase.prototype.transaction = function (this: IDBDatabase, names, mode, options) {
    const started = performance.now();
    const tx = transaction.call(this, names, mode, options);
    if (this.name === target && mode === 'readwrite') {
      tx.addEventListener('complete', () => { transactionMs = performance.now() - started; });
    }
    return tx;
  };
  const start = performance.now();
  try {
    const { inventory } = await full(source).snapshot();
    const readEnd = performance.now();
    const encoded = await encodeFullBackup(fullBackupFixture(inventory));
    const encodeEnd = performance.now();
    const file = await parseWorkbenchBackup(encoded.json);
    const verifyEnd = performance.now();
    if (file.formatVersion !== 2) throw new Error('版本错误');
    const current = await full(target).preview();
    const previewEnd = performance.now();
    const result = await full(target).replace(file.data, current);
    const restoreEnd = performance.now();
    const locator = createReactionLocator(repo(target));
    const found = await locator.find(
      Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: '合成库存样品 ' + i, cas: '' })), new AbortController().signal,
    );
    const searchEnd = performance.now();
    await new Promise(resolve => setTimeout(resolve, 50));
    const tasks = observerEntries.filter(entry => entry.startTime >= start && entry.startTime < searchEnd);
    if (found.inventoryCount !== size || found.revision !== result.inventoryRevision || found.rows.some(row => !row.candidates.length)) {
      throw new Error('恢复后索引没有覆盖预期数据');
    }
    const stored = await repo(target).readInventoryArchive();
    if (JSON.stringify(stored) !== JSON.stringify({ ...inventory, inventoryRevision: result.inventoryRevision })) {
      throw new Error('大库存恢复内容不一致');
    }
    const ms = (duration: number) => +duration.toFixed(1);
    return { size, bytes: new TextEncoder().encode(encoded.json).length, compounds: inventory.compounds.length,
      origins: inventory.origins.length, bindings: inventory.densityBindings.length, receipts: inventory.batches.length,
      snapshotMs: ms(readEnd - start), serializationMs: ms(encoded.serializationMs), checksumMs: ms(encoded.checksumMs),
      exportValidationMs: ms(encoded.validationMs), verifyMs: ms(verifyEnd - encodeEnd),
      previewMs: ms(previewEnd - encodeEnd), restoreMs: ms(restoreEnd - previewEnd),
      transactionMs: ms(transactionMs), searchMs: ms(searchEnd - restoreEnd),
      longTasks: tasks.length, maxLongTaskMs: ms(Math.max(0, ...tasks.map(entry => entry.duration))) };
  } finally {
    observer.disconnect();
    IDBDatabase.prototype.transaction = transaction;
  }
}

export async function emptyFixtureFile() {
  requireIsolated();
  return (await encodeFullBackup(fullBackupFixture(emptyArchive))).json;
}
