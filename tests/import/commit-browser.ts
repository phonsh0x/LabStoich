import { utils, write } from 'xlsx';
import { createImportCommitService, type ImportCommitRequest } from '../../src/import/commit-import';
import { parseWorkbook } from '../../src/import/parse-workbook';
import { createInventoryRepository, type InventoryRepository } from '../../src/storage/inventory-repository';
import { compound } from '../storage/inventory-fixtures';
import { confirmationFor, syntheticSheets } from './commit-fixtures';

async function prepared(repo: InventoryRepository, file: File, requestId: string): Promise<ImportCommitRequest> {
  const parsed = await parseWorkbook(file);
  if (parsed.status !== 'success') throw new Error(JSON.stringify(parsed));
  const service = createImportCommitService(repo);
  const result = await service.prepareImportCommit(await confirmationFor(parsed.workbook, await repo.getSnapshot(), requestId));
  if (result.status !== 'prepared') throw new Error(JSON.stringify(result));
  return result.request;
}

function csv(text: string): File {
  return new File([text], '合成库存.csv', { type: 'text/csv' });
}

export async function prepareXlsx() {
  const repo = createInventoryRepository(indexedDB);
  await repo.addCompound(compound('known', '64-17-5'), 0);
  const workbook = utils.book_new();
  for (const sheet of syntheticSheets) utils.book_append_sheet(workbook, utils.aoa_to_sheet(sheet.rows), sheet.name);
  const data = new Uint8Array(write(workbook, { type: 'array', bookType: 'xlsx', compression: true }));
  return prepared(repo, new File([data], '合成库存.xlsx'), 'fixture-real-xlsx');
}

export function prepareRace(database: string) {
  return prepared(createInventoryRepository(indexedDB, database), csv('名称,瓶号\n合成新身份,0001\n合成未知,0002'), 'fixture-race');
}

export async function exerciseRollback(kind: 'origins' | 'item' | 'abort' | 'stale' | 'collision') {
  const repo = createInventoryRepository(indexedDB, 'fixture-rollback-' + kind);
  const source = csv('名称,瓶号\n合成新身份,0001\n合成未知,0002');
  let request = await prepared(repo, source, 'fixture-failure');
  if (kind === 'collision') {
    await repo.addInventoryItem({
      inventoryItemId: 'import:item:' + request.planFingerprint + ':1:3', compoundId: null, laboratoryId: null,
      verificationStatus: 'unverified', dataSources: [{ sourceId: 'fixture-source', kind: 'user-input', reference: '合成来源', fields: ['inventoryItemId'] }],
    }, 0);
    request = await prepared(repo, source, 'fixture-failure');
  }
  const before = await repo.readInventoryArchive();
  const add = IDBObjectStore.prototype.add;
  const put = IDBObjectStore.prototype.put;
  const originalWrite = repo.writeInventory;
  let count = 0;
  let firstOrigin: unknown;
  try {
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      if (kind === 'item' && this.name === 'inventoryItems' && ++count === 2) {
        throw new DOMException('合成配额失败', 'QuotaExceededError');
      }
      if (kind === 'origins' && this.name === 'importOrigins') {
        if (firstOrigin !== undefined) return add.call(this, firstOrigin, key);
        firstOrigin = value;
      }
      return add.call(this, value, key);
    };
    IDBObjectStore.prototype.put = function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
      const request = put.call(this, value, key);
      if (kind === 'abort' && this.name === 'inventoryMeta') request.addEventListener('success', () => this.transaction.abort());
      return request;
    };
    const service = createImportCommitService({ ...repo, writeInventory: async plan => {
      if (kind === 'stale') await repo.addCompound(compound('fixture-other-tab'), plan.expectedInventoryRevision);
      return originalWrite(plan);
    } });
    const result = await service.commitImport(request);
    const archive = await repo.readInventoryArchive();
    const expected = kind === 'stale'
      ? { ...before, inventoryRevision: before.inventoryRevision + 1, compounds: [compound('fixture-other-tab')] }
      : before;
    if (JSON.stringify(archive) !== JSON.stringify(expected)) throw new Error('失败改变了既有库存');
    if (await service.getImportCommitResult(request.requestId) !== null) throw new Error('失败产生了提交回执');
    return { result, unchanged: kind !== 'stale', inventoryRevision: archive.inventoryRevision };
  } finally {
    IDBObjectStore.prototype.add = add;
    IDBObjectStore.prototype.put = put;
  }
}

export async function measureCommit() {
  const timings = [];
  const entries: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => entries.push(...list.getEntries()));
  observer.observe({ entryTypes: ['longtask'] });
  try {
    for (const size of [400, 3000, 12000]) {
      const repo = createInventoryRepository(indexedDB, 'fixture-perf-' + size);
      const source = csv('名称,瓶号,位置,批号\n' + Array.from({ length: size }, (_, index) =>
        '合成库存 ' + index + ',fixture-' + index + ',合成柜位,L1').join('\n'));
      const parsed = await parseWorkbook(source);
      if (parsed.status !== 'success') throw new Error('性能样本解析失败');
      const input = await confirmationFor(parsed.workbook, await repo.getSnapshot(), 'fixture-perf');
      let writeStart = 0, writeEnd = 0;
      const service = createImportCommitService({ ...repo, writeInventory: async plan => {
        writeStart = performance.now();
        const revision = await repo.writeInventory(plan);
        writeEnd = performance.now();
        return revision;
      } });
      const start = performance.now();
      const preparation = await service.prepareImportCommit(input);
      if (preparation.status !== 'prepared') throw new Error(JSON.stringify(preparation));
      const preparedAt = performance.now();
      const result = await service.commitImport(preparation.request);
      if (result.status !== 'committed' || result.counts.items !== size || result.counts.origins !== size) {
        throw new Error('性能样本未产生完整回执');
      }
      const readAt = performance.now();
      const archive = await repo.readInventoryArchive();
      const end = performance.now();
      if (archive.items.length !== size || archive.origins.length !== size || archive.inventoryRevision !== 1) throw new Error('性能样本读取不全');
      await new Promise(resolve => setTimeout(resolve, 50));
      const tasks = entries.filter(entry => entry.startTime >= start && entry.startTime < end);
      timings.push({ rows: size, prepareMs: +(preparedAt - start).toFixed(1), beforeWriteMs: +(writeStart - preparedAt).toFixed(1),
        writeMs: +(writeEnd - writeStart).toFixed(1), readMs: +(end - readAt).toFixed(1),
        longTasks: tasks.length, maxLongTaskMs: Math.max(0, ...tasks.map(entry => entry.duration)) });
    }
    return timings;
  } finally { observer.disconnect(); }
}
