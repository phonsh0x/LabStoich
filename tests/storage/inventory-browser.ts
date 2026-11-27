import { DATABASE_NAME, DATABASE_VERSION, INVENTORY_STORES, openDatabase } from '../../src/storage/database';
import { createInventoryRepository } from '../../src/storage/inventory-repository';
import { defaultLayout, LAYOUT_STORAGE_KEY, state } from '../../src/ui/model';
import { batchPlan, bottle, compound, density } from './inventory-fixtures';

const journals = 'labstoich.reaction.recovery.v1';
const keys = ['current', 'before-restore', 'restore-pending'] as const;

function same(actual: unknown, expected: unknown, description: string): void {
  const normalize = (value: unknown) => JSON.stringify(value, (_key, child: unknown) => {
    if (!child || typeof child !== 'object' || Array.isArray(child)) return child;
    const record = child as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
  });
  if (normalize(actual) !== normalize(expected)) throw new Error(description);
}

export function openNative(name: string, version: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, version);
    request.onupgradeneeded = event => { if (event.oldVersion === 0) request.result.createObjectStore('drafts'); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('测试连接被阻塞'));
  });
}

export function updateDrafts(db: IDBDatabase, entries: readonly (readonly [string, unknown])[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('drafts', 'readwrite');
    for (const [key, value] of entries) tx.objectStore('drafts').put(value, key);
    tx.oncomplete = () => resolve();
    tx.onabort = () => reject(tx.error);
  });
}

export function readDraftKeys(db: IDBDatabase): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('drafts', 'readonly');
    const reads = keys.map(key => tx.objectStore('drafts').get(key));
    tx.oncomplete = () => resolve(reads.map(read => read.result));
    tx.onabort = () => reject(tx.error);
  });
}

export async function seedLegacyWorkbench() {
  const rows = structuredClone(state.rows);
  const base = rows[0]!, target = rows[1]!;
  Object.assign(base, { name: '合成迁移基准', mw: 200, actualMassMg: 125, eq: 1, purity: 80, purityKind: 'mass-percent', rawInputs: {} });
  const densityRecord = density('legacy-bottle-density', 'legacy-compound');
  const item = bottle('legacy-bottle', 'legacy-compound');
  Object.assign(target, {
    name: '合成迁移试剂', eq: 1.1, mw: 100, purity: 100, purityKind: 'mass-percent', mode: 'volume',
    inventoryItemId: item.inventoryItemId, rawInputs: {},
    densitySelection: {
      kind: 'inventory', binding: { inventoryItemId: item.inventoryItemId, referenceIds: [], bottleDensity: densityRecord },
      context: { compounds: [compound('legacy-compound')], items: [item], references: [] },
      request: { kind: 'bottle', confirmation: {
        compositionReview: 'compatible', evidence: '合成条件经确认', acceptUncorrectedReference: true, conflictReason: null,
      } },
    },
  });
  const draft = {
    schemaVersion: 1, reactionId: 'fixture-v1-reaction', reactionName: '合成 v1 反应', reagents: [target, base, ...rows.slice(2)],
    baselineReagentId: base.id, revision: 12, updatedAt: '2026-11-18T06:00:00.000Z',
  };
  const layout = defaultLayout();
  layout.preset = 'custom';
  layout.order = [...layout.order.slice(1), layout.order[0]!];
  layout.visible.density = true;
  layout.width.eq = 131;
  const layoutText = JSON.stringify({ version: 1, ...layout });
  const journalText = JSON.stringify(draft);
  const checkpoint = { draft: { ...draft, reactionName: '合成备份前反应', revision: 11 }, layoutText };
  const pending = { journalText, layoutText };
  const old = await openNative(DATABASE_NAME, 1);
  try {
    await updateDrafts(old, [['current', draft], ['before-restore', checkpoint], ['restore-pending', pending]]);
  } finally { old.close(); }
  localStorage.setItem(LAYOUT_STORAGE_KEY, layoutText);
  localStorage.setItem(journals, journalText);
  return { draft, layout, layoutText, journalText, checkpoint, pending };
}

export async function inspectMigration() {
  const name = DATABASE_NAME;
  const db = await openDatabase(indexedDB, name);
  try {
    return { version: db.version, stores: [...db.objectStoreNames], drafts: await readDraftKeys(db),
      layoutText: localStorage.getItem(LAYOUT_STORAGE_KEY), journalText: localStorage.getItem(journals) };
  } finally { db.close(); }
}

async function expectCode(task: Promise<unknown>, code: string): Promise<void> {
  try { await task; }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === code) return;
    throw error;
  }
  throw new Error('未得到预期错误 ' + code);
}

export async function exerciseSchemaFailure() {
  const name = 'fixture-aborted-upgrade';
  const open = await openNative(name, 1);
  await updateDrafts(open, [['current', { fixture: '原草稿' }]]);
  open.close();
  const original = IDBDatabase.prototype.createObjectStore;
  try {
    IDBDatabase.prototype.createObjectStore = function (this: IDBDatabase, storeName, options) {
      if (storeName === 'inventoryItems') throw new DOMException('fixture upgrade failure', 'QuotaExceededError');
      return original.call(this, storeName, options);
    };
    await expectCode(openDatabase(indexedDB, name), 'upgrade-failed');
  } finally { IDBDatabase.prototype.createObjectStore = original; }
  const reloaded = await openNative(name, 1);
  try {
    same(reloaded.version, 1, '原生升级事务回滚至 v1');
    same([...reloaded.objectStoreNames], ['drafts'], '未留下半套库存仓库');
    same((await readDraftKeys(reloaded))[0], { fixture: '原草稿' }, '升级失败保留原草稿');
  } finally { reloaded.close(); }
}

export async function exerciseRepository() {
  const repoName = 'fixture-inventory';
  const repo = createInventoryRepository(indexedDB, repoName);
  const db = await openDatabase(indexedDB, repoName);
  same(db.version, DATABASE_VERSION, '新建数据库直接为 v2');
  same([...db.objectStoreNames].sort(), ['drafts', ...INVENTORY_STORES].sort(), '新建对象仓库完整');
  const indexes = db.transaction(['compounds', 'inventoryItems', 'importBatches', 'importOrigins'], 'readonly');
  same(indexes.objectStore('compounds').index('cas').unique, false, 'CAS 无唯一约束');
  same(indexes.objectStore('importBatches').index('planFingerprint').unique, true, '导入计划唯一');
  same(indexes.objectStore('inventoryItems').index('locationRoom').keyPath, ['laboratoryId', 'location.room'], '复合位置索引');
  db.close();
  same(await repo.getSnapshot(), { inventoryRevision: 0, compounds: [], items: [] }, '新库修订为 0');
  const initial = compound('initial-compound', '64-17-5');
  await repo.addCompound(initial, 0);
  same(await repo.getCompound(initial.compoundId), initial, 'Compound 读写');
  const revised = { ...initial, preferredName: '合成修订名称' };
  await repo.updateCompound(revised, 1);
  same(await repo.getCompound(initial.compoundId), revised, 'Compound 更新');
  const first = bottle('one', initial.compoundId, '区域 A'), second = bottle('two', initial.compoundId, '区域 B');
  const unlinked = bottle('unknown', null);
  await repo.addInventoryItem(first, 2);
  await repo.writeInventory({ expectedInventoryRevision: 3, addCompounds: [compound('same-cas', initial.cas)],
    addItems: [second, unlinked], addDensityReferences: [density('reference-1', initial.compoundId)],
    addDensityBindings: [{ inventoryItemId: first.inventoryItemId, referenceIds: ['reference-1'], bottleDensity: density('bottle-density-1', initial.compoundId) }],
  });
  same((await repo.listItemsByCompoundId(initial.compoundId)).map(item => item.location?.room), ['区域 A', '区域 B'], '独立库存瓶与位置');
  same(await repo.getInventoryItem(unlinked.inventoryItemId), unlinked, '保留未关联及未知位置');
  same((await repo.getCompound('same-cas'))?.averageMolarMass, null, 'CAS 同值可独立保存，未知 MW 留空');
  same(await repo.getInventoryRevision(), 4, '多仓写入只增一次修订');
  await expectCode(repo.deleteCompound(initial.compoundId, 4), 'referenced-compound');
  await expectCode(repo.updateInventoryItem({ ...first, compoundId: 'same-cas' }, 4), 'invalid-record');
  await expectCode(repo.addInventoryItem(bottle('broken', 'missing'), 4), 'invalid-record');
  await expectCode(repo.addCompound(initial, 4), 'id-conflict');
  await expectCode(repo.addCompound(compound('stale'), 3), 'stale-revision');
  await expectCode(repo.updateCompound({ ...revised, dataSources: compound('new-source', initial.cas).dataSources }, 4), 'provenance-conflict');
  same(await repo.getInventoryRevision(), 4, '失败写入不提前改变已提交修订');
  await repo.deleteCompound('same-cas', 4);
  same(await repo.getCompound('same-cas'), undefined, '删除无引用 Compound');

  const batch = batchPlan('atomic', 5);
  const duplicate = { ...batch, addOrigins: [...batch.addOrigins, batch.addOrigins[0]!] };
  await expectCode(repo.writeInventory(duplicate), 'id-conflict');
  same(await repo.getImportBatch(batch.addBatch.batchId), undefined, '来源 ID 冲突回滚批次');
  same(await repo.getCompound(batch.addCompounds[0]!.compoundId), undefined, '来源失败回滚已添加化合物');
  same(await repo.getInventoryItem(batch.addItems[0]!.inventoryItemId), undefined, '来源失败回滚已添加瓶');
  same(await repo.getInventoryRevision(), 5, '原生事务中止保留修订');
  await repo.writeInventory(batch);
  same(await repo.getItemsByBatch(batch.addBatch.batchId), batch.addItems, '按批次读库存');
  same(await repo.getBatchByRequestId(batch.addBatch.requestId), batch.addBatch, '按请求号读取成功批次');
  same(await repo.getBatchByPlanFingerprint(batch.addBatch.planFingerprint), batch.addBatch, '按计划摘要读取成功批次');
  same((await repo.getImportOrigins(batch.addBatch.batchId)).length, 2, '按批次读来源');
  const imported = batch.addItems[0]!;
  same((await repo.getOriginsByEntity('inventory-item', imported.inventoryItemId))[0]?.fields[0]?.raw, ' 合成样品 ', '保留源文本');
  const sameRequest = batchPlan('request', 6);
  await expectCode(repo.writeInventory({ ...sameRequest, addBatch: { ...sameRequest.addBatch, requestId: batch.addBatch.requestId } }), 'id-conflict');
  await expectCode(repo.writeInventory({ ...sameRequest, addBatch: { ...sameRequest.addBatch, planFingerprint: batch.addBatch.planFingerprint } }), 'id-conflict');
  await expectCode(repo.updateInventoryItem({ ...imported, dataSources: bottle(imported.inventoryItemId, imported.compoundId).dataSources }, 6), 'provenance-conflict');
  await repo.updateInventoryItem({ ...imported, notes: '合成备注变更' }, 6);
  same((await repo.getInventoryItem(imported.inventoryItemId))?.dataSources, imported.dataSources, '编辑保留原来源');
  await expectCode(repo.addInventoryItem({ ...imported, inventoryItemId: 'copied-source' }, 7), 'invalid-record');

  const add = IDBObjectStore.prototype.add;
  try {
    IDBObjectStore.prototype.add = function (this: IDBObjectStore, value, key) {
      if (this.name === 'inventoryItems' && value.inventoryItemId === 'quota') throw new DOMException('fixture quota', 'QuotaExceededError');
      return add.call(this, value, key);
    };
    await expectCode(repo.writeInventory({ expectedInventoryRevision: 7, addCompounds: [compound('quota-compound')], addItems: [bottle('quota', 'quota-compound')] }), 'quota-exceeded');
  } finally { IDBObjectStore.prototype.add = add; }
  same(await repo.getCompound('quota-compound'), undefined, '空间不足回滚跨仓写入');
  same(await repo.checkInventoryIntegrity(), 7, '一致性扫描无悬空引用');

  const linked = batchPlan('linked', 7);
  const linkedItem = { ...linked.addItems[0]!, compoundId: initial.compoundId };
  const linkedBatch = { ...linked.addBatch, summary: { ...linked.addBatch.summary,
    createdCompoundIds: [], linkedCompoundIds: [initial.compoundId] } };
  await repo.writeInventory({ ...linked, addBatch: linkedBatch, addCompounds: [], addItems: [linkedItem],
    addOrigins: linked.addOrigins.filter(origin => origin.entityType === 'inventory-item') });
  same((await repo.getImportBatch(linkedBatch.batchId))?.fileName, batch.addBatch.fileName, '同名文件的独立计划可提交');
  same((await repo.getItemsByBatch(linkedBatch.batchId))[0]?.compoundId, initial.compoundId, '批次可链接既有化合物');
  same(await repo.checkInventoryIntegrity(), 8, '保留两笔独立批次的记录完整性');
  return { database: repoName, revision: 8, item: imported.inventoryItemId, batchId: batch.addBatch.batchId };
}

export async function inventoryPerformance() {
  const timing = [];
  const longTasks: PerformanceEntry[] = [];
  const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries()));
  observer.observe({ entryTypes: ['longtask'] });
  for (const quantity of [400, 3_000, 12_000]) {
    const repo = createInventoryRepository(indexedDB, 'fixture-performance-' + quantity);
    const compounds = Array.from({ length: 20 }, (_, i) => compound('fixture-' + i));
    const items = Array.from({ length: quantity }, (_, i) => bottle('fixture-bottle-' + i, compounds[i % compounds.length]!.compoundId, '测试区'));
    const start = performance.now();
    same(await repo.writeInventory({ expectedInventoryRevision: 0, addCompounds: compounds, addItems: items }), 1, '单事务批量保存');
    const written = performance.now();
    same((await repo.getSnapshot()).items.length, quantity, '完整读取库存快照');
    const read = performance.now();
    same((await repo.listItemsByCompoundId(compounds[0]!.compoundId)).length, quantity / compounds.length, '用非唯一外键索引读取');
    const end = performance.now();
    await new Promise(resolve => setTimeout(resolve, 50));
    const tasks = longTasks.filter(entry => entry.startTime >= start && entry.startTime < end);
    timing.push({ rows: quantity, writeMs: +(written - start).toFixed(1), readMs: +(read - written).toFixed(1),
      indexMs: +(end - read).toFixed(1), longTasks: tasks.length, maxLongTaskMs: Math.max(0, ...tasks.map(task => task.duration)) });
  }
  observer.disconnect();
  return timing;
}
