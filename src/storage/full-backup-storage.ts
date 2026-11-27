import { DATABASE_VERSION, INVENTORY_META_KEY, INVENTORY_STORES } from './database';
import { validateFullBackupData, type FullBackupData } from './full-backup';
import { inventoryTransactions, metadata, readInventoryArchiveFromTransaction, request } from './inventory-transactions';
import { InventoryStoreError, type ImportBatch, type InventoryArchive } from './inventory-types';
import { JOURNAL_KEY, parseReactionDraft, reconcileReactionDraft, serializeReactionDraft, type ReactionDraft } from './reaction-draft';

const stores = ['drafts', ...INVENTORY_STORES] as const;
const archiveStores = {
  compounds: 'compounds', inventoryItems: 'items', densityReferences: 'densityReferences',
  inventoryDensityBindings: 'densityBindings', importBatches: 'batches', importOrigins: 'origins',
} as const satisfies Record<Exclude<typeof INVENTORY_STORES[number], 'inventoryMeta'>, keyof InventoryArchive>;
type ArchiveStore = keyof typeof archiveStores;
const archiveStoreNames = Object.keys(archiveStores) as ArchiveStore[];
const restoreBatchSize = 256;

async function addArchiveRecords(store: IDBObjectStore, records: readonly unknown[]): Promise<void> {
  for (let start = 0; start < records.length; start += restoreBatchSize) {
    const end = Math.min(start + restoreBatchSize, records.length);
    for (let index = start; index < end - 1; index++) store.add(records[index]);
    // 通过本事务请求让出主线程，下一批在成功事件后的微任务内继续排队。
    await request(store.add(records[end - 1]));
  }
}

export interface InventoryCounts {
  readonly compounds: number;
  readonly inventoryItems: number;
  readonly densityReferences: number;
  readonly inventoryDensityBindings: number;
  readonly importBatches: number;
  readonly importOrigins: number;
  readonly receipts: number;
}

export function countBackupInventory(inventory: InventoryArchive): InventoryCounts {
  return {
    compounds: inventory.compounds.length, inventoryItems: inventory.items.length, densityReferences: inventory.densityReferences.length,
    inventoryDensityBindings: inventory.densityBindings.length, importBatches: inventory.batches.length, importOrigins: inventory.origins.length,
    receipts: countReceipts(inventory.batches),
  };
}

function countReceipts(batches: readonly ImportBatch[]): number {
  return batches.filter(batch => batch.commit !== undefined).length;
}

interface LocalState {
  readonly journal: string | null;
  readonly layout: string | null;
  readonly preferences: string | null;
}

export interface RestorePreview {
  readonly inventoryRevision: number;
  readonly inventory: InventoryCounts;
  readonly draft: ReactionDraft | null;
  readonly local: LocalState;
}

function draftIdentity(draft: ReactionDraft | null): string | null {
  return draft && serializeReactionDraft(draft);
}

function assertSchema(db: IDBDatabase): void {
  if (db.version !== DATABASE_VERSION || db.objectStoreNames.length !== stores.length
    || stores.some(store => !db.objectStoreNames.contains(store))) throw new Error('本地数据库仓库与备份版本不匹配');
}

async function readDraft(tx: IDBTransaction, local: LocalState): Promise<{ draft: ReactionDraft | null; current: unknown }> {
  const drafts = tx.objectStore('drafts');
  const [keys, current, pending, metaKeys] = await Promise.all([
    request(drafts.getAllKeys()), request(drafts.get('current')), request(drafts.get('restore-pending')),
    request(tx.objectStore('inventoryMeta').getAllKeys()),
  ]);
  if (pending !== undefined) throw new Error('上次恢复尚待同步，请重新打开工作台');
  if (keys.some(key => key !== 'current' && key !== 'before-restore')
    || metaKeys.length !== 1 || metaKeys[0] !== INVENTORY_META_KEY) throw new Error('数据库含当前备份版本未识别的业务记录');
  return { current, draft: reconcileReactionDraft(current, local.journal) };
}

function freshRevision(source: number, target: number): number {
  const latest = Math.max(source, target);
  if (latest === Number.MAX_SAFE_INTEGER) throw new Error('数据修订号已达到上限，无法安全恢复');
  return latest + 1;
}

/** 访问层必须先核对来源、编辑锁和恢复门禁，再调用此存储边界。 */
export function createFullBackupStorage(factory: IDBFactory, databaseName: string, storage: Pick<Storage, 'getItem'>,
  layoutKey: string, preferencesKey: string) {
  const run = inventoryTransactions(factory, databaseName);
  const readLocal = (): LocalState => ({
    journal: storage.getItem(JOURNAL_KEY), layout: storage.getItem(layoutKey), preferences: storage.getItem(preferencesKey),
  });
  function assertLocal(expected: LocalState): void {
    const current = readLocal();
    if (current.journal !== expected.journal || current.layout !== expected.layout || current.preferences !== expected.preferences) {
      throw new Error('当前草稿或布局已变更，请重新预览');
    }
  }

  async function consistentRead<T>(read: (tx: IDBTransaction, local: LocalState) => Promise<T>): Promise<T> {
    const local = readLocal();
    const result = await run(stores, 'readonly', (tx, db) => {
      assertSchema(db);
      return read(tx, local);
    });
    assertLocal(local);
    return result;
  }

  const snapshot = () => consistentRead(async (tx, local) => {
    const [reaction, inventory] = await Promise.all([readDraft(tx, local), readInventoryArchiveFromTransaction(tx)]);
    return { draft: reaction.draft, inventory };
  });

  const preview = () => consistentRead(async (tx, local): Promise<RestorePreview> => {
    const [reaction, meta, counts, batches] = await Promise.all([
      readDraft(tx, local), metadata(tx),
      Promise.all(archiveStoreNames.map(async store => [store, await request(tx.objectStore(store).count())] as const)),
      request<ImportBatch[]>(tx.objectStore('importBatches').getAll()),
    ]);
    const inventory = Object.fromEntries(counts) as Record<ArchiveStore, number>;
    return { draft: reaction.draft, inventoryRevision: meta.inventoryRevision, local, inventory: { ...inventory, receipts: countReceipts(batches) } };
  });

  async function replace(data: FullBackupData, expected: RestorePreview) {
    const validated = validateFullBackupData(data);
    const archive = validated.inventory;
    assertLocal(expected.local);
    const desiredDraft = parseReactionDraft({
      ...validated.reaction, revision: freshRevision(validated.reaction.revision, expected.draft?.revision ?? 0), updatedAt: new Date().toISOString(),
    });
    const inventoryRevision = freshRevision(archive.inventoryRevision, expected.inventoryRevision);
    const journalText = serializeReactionDraft(desiredDraft);
    const layoutText = JSON.stringify({ version: 1, ...validated.layout });
    const preferencesText = JSON.stringify({ version: 1, ...validated.preferences });
    await run(stores, 'readwrite', async (tx, db) => {
      assertSchema(db);
      const [reaction, meta] = await Promise.all([readDraft(tx, expected.local), metadata(tx)]);
      assertLocal(expected.local);
      if (meta.inventoryRevision !== expected.inventoryRevision) {
        throw new InventoryStoreError('stale-revision', '当前库存修订已变化，请重新预览');
      }
      if (draftIdentity(reaction.draft) !== draftIdentity(expected.draft)) throw new Error('当前草稿已变化，请重新预览');
      await Promise.all(archiveStoreNames.map(store => request(tx.objectStore(store).clear())));
      for (const store of archiveStoreNames) {
        await addArchiveRecords(tx.objectStore(store), archive[archiveStores[store]]);
      }
      tx.objectStore('inventoryMeta').put({ schemaVersion: archive.schemaVersion, inventoryRevision }, INVENTORY_META_KEY);
      const drafts = tx.objectStore('drafts');
      drafts.put({ draft: reaction.current ?? null, layoutText: expected.local.layout }, 'before-restore');
      drafts.put(desiredDraft, 'current');
      drafts.put({ journalText, layoutText, preferencesText, inventoryRevision }, 'restore-pending');
    }, { durability: 'strict' });
    return { draft: desiredDraft, inventoryRevision };
  }

  return { snapshot, preview, replace };
}
