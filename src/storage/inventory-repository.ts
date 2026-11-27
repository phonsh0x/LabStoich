import type { Compound, DensityReference } from '../chemistry/types';
import { hasSafeData } from '../import/preview-input';
import type { InventorySnapshot } from '../import/preview-types';
import type { InventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryItem } from '../inventory/types';
import { DATABASE_NAME, INVENTORY_META_KEY, INVENTORY_STORES } from './database';
import {
  checkedBinding, checkedCompound, checkedDensity, checkedItem, checkItemOrigin, checkOriginRecord,
  invalidRecord, originKey, preserveSources, validateInventoryArchive,
} from './inventory-integrity';
import { inventoryTransactions, metadata, readInventoryArchiveFromTransaction, request, type StoreName } from './inventory-transactions';
import { commitOriginsMatch, id, natural, validImportBatch, validImportOrigin } from './inventory-records';
import { InventoryStoreError, type ImportBatch, type ImportRowOrigin, type InventoryWritePlan } from './inventory-types';

export { InventoryStoreError } from './inventory-types';
export { validateInventoryArchive } from './inventory-integrity';
export type * from './inventory-types';

const snapshotStores = ['compounds', 'inventoryItems', 'inventoryMeta'] as const;

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new InventoryStoreError('not-found', '找不到要编辑的库存记录');
  return value;
}

function checkedKey(value: string): string {
  if (!id(value)) invalidRecord('id');
  return value;
}

function preparePlan(input: InventoryWritePlan): InventoryWritePlan {
  if (!hasSafeData(input) || !natural(input?.expectedInventoryRevision)) invalidRecord('inventoryWritePlan');
  const groups = [
    input.addCompounds, input.updateCompounds, input.deleteCompoundIds, input.addItems, input.updateItems,
    input.addDensityReferences, input.addDensityBindings, input.addOrigins,
  ];
  if (groups.some(group => group !== undefined && !Array.isArray(group))) invalidRecord('inventoryWritePlan');
  if (!groups.some(group => group?.length) && input.addBatch === undefined) invalidRecord('inventoryWritePlan');
  const compoundKeys = [...(input.addCompounds ?? []).map(row => row?.compoundId),
    ...(input.updateCompounds ?? []).map(row => row?.compoundId), ...(input.deleteCompoundIds ?? [])];
  const itemKeys = [...(input.addItems ?? []).map(row => row?.inventoryItemId), ...(input.updateItems ?? []).map(row => row?.inventoryItemId)];
  for (const keys of [compoundKeys, itemKeys, (input.addDensityReferences ?? []).map(row => row?.id),
    (input.addDensityBindings ?? []).map(row => row?.inventoryItemId)]) {
    if (!keys.every(id) || new Set(keys).size !== keys.length) invalidRecord('inventoryWritePlan.ids');
  }
  if (input.addBatch !== undefined && !validImportBatch(input.addBatch)) invalidRecord('importBatch');
  const batch = input.addBatch;
  const origins = input.addOrigins ?? [];
  if (origins.length && (!batch || origins.some(origin => !validImportOrigin(origin, batch)))) invalidRecord('importOrigins');
  if (batch) {
    if (batch.commit) {
      const itemsById = new Map((input.addItems ?? []).map(item => [item.inventoryItemId, item]));
      if (batch.commit.inventoryRevisionBefore !== input.expectedInventoryRevision || !commitOriginsMatch(batch, origins)
        || batch.commit.rows.some(row => row.action === 'create-item'
          && itemsById.get(row.inventoryItemId)?.compoundId !== row.compoundId)) invalidRecord('importBatch.commit');
    }
    const expected = batch.summary;
    const matches = (keys: readonly string[], declared: readonly string[]) => {
      const actual = new Set(keys);
      return actual.size === declared.length && declared.every(key => actual.has(key));
    };
    if (!matches((input.addCompounds ?? []).map(row => row.compoundId), expected.createdCompoundIds)
      || !matches((input.addItems ?? []).map(row => row.inventoryItemId), expected.createdInventoryItemIds)) invalidRecord('importBatch.summary');
    const covered = new Set(origins.map(origin => JSON.stringify([origin.entityType, origin.entityId])));
    if (expected.createdCompoundIds.some(key => !covered.has(JSON.stringify(['compound', key])))
      || expected.createdInventoryItemIds.some(key => !covered.has(JSON.stringify(['inventory-item', key])))) invalidRecord('importBatch.origins');
    const created = new Set(expected.createdCompoundIds);
    const linked = new Set((input.addItems ?? []).flatMap(item => item.compoundId && !created.has(item.compoundId) ? [item.compoundId] : []));
    if (expected.linkedCompoundIds.length !== linked.size || !expected.linkedCompoundIds.every(key => linked.has(key))) invalidRecord('importBatch.summary.linkedCompoundIds');
  }
  return structuredClone(input);
}

async function writePlan(tx: IDBTransaction, plan: InventoryWritePlan): Promise<number> {
  const meta = await metadata(tx);
  if (plan.expectedInventoryRevision !== meta.inventoryRevision) {
    throw new InventoryStoreError('stale-revision', '库存版本已变更，请重新读取库存并确认');
  }
  if (meta.inventoryRevision === Number.MAX_SAFE_INTEGER) {
    throw new InventoryStoreError('revision-exhausted', '库存修订号已达上限，请保留原数据并联系维护者');
  }
  const compounds = tx.objectStore('compounds'), items = tx.objectStore('inventoryItems');
  const densities = tx.objectStore('densityReferences'), bindings = tx.objectStore('inventoryDensityBindings');
  const origins = tx.objectStore('importOrigins'), batches = tx.objectStore('importBatches');
  if (plan.addBatch) await request(batches.add(plan.addBatch));
  const compoundCache = new Map<string, Promise<Compound | undefined>>();
  const compoundById = (key: string) => {
    let cached = compoundCache.get(key);
    if (!cached) {
      cached = request<Compound | undefined>(compounds.get(key));
      compoundCache.set(key, cached);
    }
    return cached;
  };
  const addCompounds = (plan.addCompounds ?? []).map(checkedCompound);
  const updateCompounds = (plan.updateCompounds ?? []).map(checkedCompound);
  await Promise.all([
    ...addCompounds.map(async compound => request(compounds.add(compound))),
    ...updateCompounds.map(async next => {
      preserveSources(required(await request<Compound | undefined>(compounds.get(next.compoundId))), next);
      await request(compounds.put(next));
    }),
  ]);

  const allItems = [...(plan.addItems ?? []), ...(plan.updateItems ?? [])];
  const references = plan.addDensityReferences ?? [];
  const neededCompounds = new Set<string>();
  for (const entity of [...allItems, ...references]) if (id(entity.compoundId)) neededCompounds.add(entity.compoundId);
  const knownIds = new Set<string>();
  await Promise.all([...neededCompounds].map(async key => { if (await compoundById(key)) knownIds.add(key); }));
  const addItems = (plan.addItems ?? []).map(item => checkedItem(item, knownIds));
  const updateItems = (plan.updateItems ?? []).map(item => checkedItem(item, knownIds));
  const addReferences = references.map(ref => checkedDensity(ref, knownIds));
  await Promise.all([
    ...addItems.map(async item => request(items.add(item))),
    ...updateItems.map(async next => {
      const previous = required(await request<InventoryItem | undefined>(items.get(next.inventoryItemId)));
      preserveSources(previous, next);
      if (next.compoundId !== previous.compoundId && await request(bindings.getKey(next.inventoryItemId)) !== undefined) {
        invalidRecord('inventoryItem.compoundId');
      }
      await request(items.put(next));
    }),
    ...addReferences.map(async ref => {
      if (await request(bindings.index('bottleDensityId').getKey(ref.id)) !== undefined) invalidRecord('densityReference.id');
      await request(densities.add(ref));
    }),
  ]);

  await Promise.all((plan.addDensityBindings ?? []).map(async binding => {
    const [item, references] = await Promise.all([
      request<InventoryItem | undefined>(items.get(binding.inventoryItemId)),
      Array.isArray(binding.referenceIds)
        ? Promise.all(binding.referenceIds.map(refId => request<DensityReference | undefined>(densities.get(checkedKey(refId)))))
        : [],
    ]);
    if (references.some(ref => ref === undefined)) invalidRecord('binding.referenceIds');
    const compound = item?.compoundId ? await compoundById(item.compoundId) : undefined;
    const checked = checkedBinding(binding, item, compound, references as DensityReference[]);
    if (checked.bottleDensity && await request(densities.getKey(checked.bottleDensity.id)) !== undefined) invalidRecord('binding.bottleDensity.id');
    await request(bindings.add(checked));
  }));

  const batch = plan.addBatch;
  if (batch) {
    await Promise.all((plan.addOrigins ?? []).map(async origin => {
      const key = origin.entityId;
      let entity: Compound | InventoryItem | DensityReference | undefined;
      switch (origin.entityType) {
        case 'compound': entity = await compoundById(key); break;
        case 'inventory-item': entity = await request<InventoryItem | undefined>(items.get(key)); break;
        case 'density-reference': entity = await request<DensityReference | undefined>(densities.get(key)); break;
        case 'bottle-density': entity = (await request<InventoryDensityBinding | undefined>(bindings.index('bottleDensityId').get(key)))?.bottleDensity ?? undefined; break;
      }
      checkOriginRecord(origin, batch, entity);
      await request(origins.add(origin));
    }));
  }
  await Promise.all([...addItems, ...updateItems].flatMap(item => item.dataSources.filter(source => source.importOrigin)
    .map(async source => {
      const origin = await request<ImportRowOrigin | undefined>(origins.index('entitySource').get(originKey('inventory-item', item.inventoryItemId, source.sourceId)));
      checkItemOrigin(item, origin, source);
    })));

  await Promise.all((plan.deleteCompoundIds ?? []).map(async key => {
    required(await request(compounds.getKey(key)));
    const counts = await Promise.all([
      request(items.index('compoundId').count(key)), request(densities.index('compoundId').count(key)),
      request(origins.index('entity').count(['compound', key])),
      request(batches.index('createdCompoundIds').count(key)), request(batches.index('linkedCompoundIds').count(key)),
    ]);
    if (counts.some(count => count !== 0)) {
      throw new InventoryStoreError('referenced-compound', '库存、密度或导入来源仍引用该化合物，无法删除', 'compound.compoundId');
    }
    await request(compounds.delete(key));
  }));

  const inventoryRevision = meta.inventoryRevision + 1;
  await request(tx.objectStore('inventoryMeta').put({ schemaVersion: meta.schemaVersion, inventoryRevision }, INVENTORY_META_KEY));
  return inventoryRevision;
}

export function createInventoryRepository(factory: IDBFactory | null | undefined, databaseName = DATABASE_NAME) {
  const run = inventoryTransactions(factory, databaseName);

  function lookup<T>(store: StoreName, key: string, index?: string): Promise<T | undefined> {
    return run([store], 'readonly', tx => {
      const records = tx.objectStore(store);
      return request((index ? records.index(index) : records).get(checkedKey(key)));
    });
  }
  function listInventoryItems(): Promise<readonly InventoryItem[]> {
    return run(['inventoryItems'], 'readonly', tx => request(tx.objectStore('inventoryItems').getAll()));
  }
  function getSnapshot(): Promise<InventorySnapshot> {
    return run(snapshotStores, 'readonly', async tx => {
      const [meta, compounds, items] = await Promise.all([
        metadata(tx), request<Compound[]>(tx.objectStore('compounds').getAll()), request<InventoryItem[]>(tx.objectStore('inventoryItems').getAll()),
      ]);
      return { inventoryRevision: meta.inventoryRevision, compounds, items };
    });
  }
  const readInventoryArchive = () => run(INVENTORY_STORES, 'readonly', readInventoryArchiveFromTransaction);
  async function writeInventory(input: InventoryWritePlan): Promise<number> {
    const plan = preparePlan(input);
    return run(['drafts', ...INVENTORY_STORES], 'readwrite', async tx => {
      const pending = await request(tx.objectStore('drafts').get('restore-pending'));
      if (pending !== undefined) {
        throw new InventoryStoreError('transaction-failed', '完整恢复尚待同步，请在编辑页重新打开工作台');
      }
      return writePlan(tx, plan);
    });
  }

  return {
    writeInventory,
    addCompound: (compound: Compound, expectedInventoryRevision: number) => writeInventory({ expectedInventoryRevision, addCompounds: [compound] }),
    updateCompound: (compound: Compound, expectedInventoryRevision: number) => writeInventory({ expectedInventoryRevision, updateCompounds: [compound] }),
    deleteCompound: (compoundId: string, expectedInventoryRevision: number) => writeInventory({ expectedInventoryRevision, deleteCompoundIds: [compoundId] }),
    addInventoryItem: (item: InventoryItem, expectedInventoryRevision: number) => writeInventory({ expectedInventoryRevision, addItems: [item] }),
    updateInventoryItem: (item: InventoryItem, expectedInventoryRevision: number) => writeInventory({ expectedInventoryRevision, updateItems: [item] }),
    getCompound: (key: string) => lookup<Compound>('compounds', key),
    getInventoryItem: (key: string) => lookup<InventoryItem>('inventoryItems', key),
    listInventoryItems,
    listItemsByCompoundId: (key: string): Promise<readonly InventoryItem[]> =>
      run(['inventoryItems'], 'readonly', tx => request(tx.objectStore('inventoryItems').index('compoundId').getAll(checkedKey(key)))),
    getImportBatch: (key: string) => lookup<ImportBatch>('importBatches', key),
    getBatchByRequestId: (key: string) => lookup<ImportBatch>('importBatches', key, 'requestId'),
    getBatchByPlanFingerprint: (key: string) => lookup<ImportBatch>('importBatches', key, 'planFingerprint'),
    getImportOrigins: (key: string): Promise<readonly ImportRowOrigin[]> =>
      run(['importOrigins'], 'readonly', tx => request(tx.objectStore('importOrigins').index('batchId').getAll(checkedKey(key)))),
    getOriginsByEntity: (entityType: ImportRowOrigin['entityType'], key: string): Promise<readonly ImportRowOrigin[]> =>
      run(['importOrigins'], 'readonly', tx => request(tx.objectStore('importOrigins').index('entity').getAll([entityType, checkedKey(key)]))),
    getItemsByBatch: (key: string): Promise<readonly InventoryItem[]> => run(['inventoryItems', 'importBatches'], 'readonly', async tx => {
      const batch: ImportBatch | undefined = await request(tx.objectStore('importBatches').get(checkedKey(key)));
      const items = tx.objectStore('inventoryItems');
      return Promise.all((batch?.summary.createdInventoryItemIds ?? []).map(async id => required(await request<InventoryItem | undefined>(items.get(id)))));
    }),
    getInventoryRevision: () => run(['inventoryMeta'], 'readonly', tx => metadata(tx).then(meta => meta.inventoryRevision)),
    getSnapshot,
    readInventoryArchive,
    checkInventoryIntegrity: async () => {
      const archive = await readInventoryArchive();
      validateInventoryArchive(archive);
      return archive.inventoryRevision;
    },
  };
}

export type InventoryRepository = ReturnType<typeof createInventoryRepository>;
