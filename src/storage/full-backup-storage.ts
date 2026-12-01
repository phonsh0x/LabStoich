import { DATABASE_VERSION, INVENTORY_META_KEY, INVENTORY_STORES, ROUTE_STORE } from './database';
import { validateFullBackupData, type FullBackupData } from './full-backup';
import { inventoryTransactions, metadata, readInventoryArchiveFromTransaction, request } from './inventory-transactions';
import { InventoryStoreError, type ImportBatch, type InventoryArchive } from './inventory-types';
import { JOURNAL_KEY, parseReactionDraft, reconcileReactionDraft, serializeReactionDraft, type ReactionDraft } from './reaction-draft';
import { DEFAULT_PROJECT, preserveCounters, reactionRecord } from '../history/workspace';
import { bumpWorkspace, readWorkspace, saveWorkspace, workspaceStores } from './workspace-storage';
import { requireRouteArchive } from './route-evidence';

const stores = [...workspaceStores, ROUTE_STORE, ...INVENTORY_STORES] as const;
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
  readonly workspaceRevision?: number;
  readonly workspaceCount?: number;
  readonly routeCount?: number;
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
    const [reaction, inventory, workspace, evidence] = await Promise.all([readDraft(tx, local), readInventoryArchiveFromTransaction(tx),
      readWorkspace(tx), request(tx.objectStore(ROUTE_STORE).getAll())]);
    const routes = requireRouteArchive(evidence, workspace?.head.routes ?? []);
    return { draft: reaction.draft, inventory, workspace, routes };
  });

  const preview = () => consistentRead(async (tx, local): Promise<RestorePreview> => {
    const [reaction, meta, counts, batches, workspace] = await Promise.all([
      readDraft(tx, local), metadata(tx),
      Promise.all(archiveStoreNames.map(async store => [store, await request(tx.objectStore(store).count())] as const)),
      request<ImportBatch[]>(tx.objectStore('importBatches').getAll()),
      readWorkspace(tx),
    ]);
    const inventory = Object.fromEntries(counts) as Record<ArchiveStore, number>;
    return { draft: reaction.draft, inventoryRevision: meta.inventoryRevision, local, inventory: { ...inventory, receipts: countReceipts(batches) },
      ...(workspace ? { workspaceRevision: workspace.head.revision, workspaceCount: workspace.records.length,
        routeCount: workspace.head.routes?.length ?? 0 } : {}) };
  });

  async function replace(data: FullBackupData, expected: RestorePreview) {
    const validated = validateFullBackupData(data);
    const archive = validated.inventory;
    assertLocal(expected.local);
    let desiredDraft = parseReactionDraft({
      ...validated.reaction, revision: freshRevision(validated.reaction.revision, expected.draft?.revision ?? 0), updatedAt: new Date().toISOString(),
    });
    const inventoryRevision = freshRevision(archive.inventoryRevision, expected.inventoryRevision);
    const layoutText = JSON.stringify({ version: 1, ...validated.layout });
    const preferencesText = JSON.stringify({ version: 1, ...validated.preferences });
    await run(stores, 'readwrite', async (tx, db) => {
      assertSchema(db);
      const [reaction, meta, live] = await Promise.all([readDraft(tx, expected.local), metadata(tx), readWorkspace(tx)]);
      assertLocal(expected.local);
      if (meta.inventoryRevision !== expected.inventoryRevision) {
        throw new InventoryStoreError('stale-revision', '当前库存修订已变化，请重新预览');
      }
      if (draftIdentity(reaction.draft) !== draftIdentity(expected.draft)) throw new Error('当前草稿已变化，请重新预览');
      if (live?.head.revision !== expected.workspaceRevision) throw new Error('项目工作区已变化，请重新预览');
      if (validated.workspace) {
        const restored = structuredClone(validated.workspace);
        const active = restored.records.find(row => row.id === restored.head.activeId)!;
        // 反应原修改日期来自文件。递增仅用于本机日志和冲突检查。
        desiredDraft = { ...active.draft, revision: desiredDraft.revision };
        active.draft = desiredDraft;
        if (live) preserveCounters(restored.head, live.head);
        restored.head.revision = Math.max(restored.head.revision, expected.workspaceRevision ?? 0);
        bumpWorkspace(restored.head);
        const routes = tx.objectStore(ROUTE_STORE);
        await Promise.all([request(tx.objectStore('reactionRecords').clear()), request(routes.clear())]);
        await addArchiveRecords(routes, validated.routes ?? []);
        saveWorkspace(tx, restored, null);
      } else if (live) {
        const restored = structuredClone(live);
        if (restored.records.some(row => row.id === desiredDraft.reactionId)) desiredDraft = { ...desiredDraft, reactionId: crypto.randomUUID() };
        restored.head.activeId = desiredDraft.reactionId;
        restored.records.push(reactionRecord(desiredDraft, { projectId: DEFAULT_PROJECT, seriesId: null }, new Date().toISOString()));
        bumpWorkspace(restored.head);
        saveWorkspace(tx, restored, live);
      }
      await Promise.all(archiveStoreNames.map(store => request(tx.objectStore(store).clear())));
      for (const store of archiveStoreNames) {
        await addArchiveRecords(tx.objectStore(store), archive[archiveStores[store]]);
      }
      tx.objectStore('inventoryMeta').put({ schemaVersion: archive.schemaVersion, inventoryRevision }, INVENTORY_META_KEY);
      const drafts = tx.objectStore('drafts');
      drafts.put({ draft: reaction.current ?? null, layoutText: expected.local.layout }, 'before-restore');
      drafts.put(desiredDraft, 'current');
      drafts.put({ journalText: serializeReactionDraft(desiredDraft), layoutText, preferencesText, inventoryRevision }, 'restore-pending');
    }, { durability: 'strict' });
    return { draft: desiredDraft, inventoryRevision };
  }

  return { snapshot, preview, replace };
}
