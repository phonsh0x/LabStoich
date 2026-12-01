import type { Compound, DensityReference } from '../chemistry/types';
import type { InventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryItem } from '../inventory/types';
import { INVENTORY_META_KEY, INVENTORY_SCHEMA_VERSION, INVENTORY_STORES, REACTION_STORES, ROUTE_STORE, openDatabase } from './database';
import { natural } from './inventory-records';
import { InventoryStoreError, type ImportBatch, type ImportRowOrigin, type InventoryArchive } from './inventory-types';

export type StoreName = 'drafts' | typeof ROUTE_STORE | typeof INVENTORY_STORES[number] | typeof REACTION_STORES[number];
type Metadata = Pick<InventoryArchive, 'schemaVersion' | 'inventoryRevision'>;

export function request<T>(pending: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    pending.onsuccess = () => resolve(pending.result);
    pending.onerror = () => reject(pending.error);
  });
}

export async function metadata(tx: IDBTransaction): Promise<Metadata> {
  const value: Metadata | undefined = await request(tx.objectStore('inventoryMeta').get(INVENTORY_META_KEY));
  if (value?.schemaVersion !== INVENTORY_SCHEMA_VERSION || !natural(value.inventoryRevision) || Object.keys(value).length !== 2) {
    throw new InventoryStoreError('schema-incompatible', '库存元数据版本不兼容或已损坏，原数据已保留', 'inventoryMeta');
  }
  return value;
}

function storageError(cause: unknown): InventoryStoreError {
  if (cause instanceof InventoryStoreError) return cause;
  if (cause instanceof DOMException && cause.name === 'ConstraintError') {
    return new InventoryStoreError('id-conflict', 'ID、请求号或导入计划已存在', null, cause);
  }
  if (cause instanceof DOMException && cause.name === 'QuotaExceededError') {
    return new InventoryStoreError('quota-exceeded', '本地存储空间不足，写入已撤销', null, cause);
  }
  const detail = cause instanceof Error && !(cause instanceof DOMException) ? '。' + cause.message : '';
  return new InventoryStoreError('transaction-failed', '库存事务未完成，未提交的写入已撤销' + detail, null, cause);
}

export function inventoryTransactions(factory: IDBFactory | null | undefined, databaseName: string) {
  async function run<T>(names: readonly StoreName[], mode: IDBTransactionMode, work: (tx: IDBTransaction, db: IDBDatabase) => Promise<T>, options?: IDBTransactionOptions): Promise<T> {
    const db = await openDatabase(factory, databaseName);
    try {
      const tx = db.transaction(names, mode, options);
      let firstError: DOMException | null = null;
      tx.addEventListener('error', event => {
        firstError ??= (event.target as IDBRequest).error;
      });
      const finished = new Promise<DOMException | null | 'complete'>(resolve => {
        tx.oncomplete = () => resolve('complete');
        tx.onabort = () => resolve(firstError ?? tx.error);
      });
      let value: T;
      try { value = await work(tx, db); }
      catch (error) {
        try { tx.abort(); } catch { /* 原生错误可能已触发回滚。 */ }
        const outcome = await finished;
        // 主动回滚可令尚未完成的请求报告 AbortError，保留最初的写入或业务错误。
        const cause = error instanceof DOMException && error.name === 'AbortError' && outcome !== 'complete' && outcome
          ? outcome : error;
        throw storageError(cause);
      }
      const outcome = await finished;
      if (outcome !== 'complete') throw storageError(outcome);
      return value;
    } catch (error) {
      throw storageError(error);
    } finally { db.close(); }
  }
  return run;
}

export async function readInventoryArchiveFromTransaction(tx: IDBTransaction): Promise<InventoryArchive> {
  const [meta, compounds, items, densityReferences, densityBindings, batches, origins] = await Promise.all([
    metadata(tx), request<Compound[]>(tx.objectStore('compounds').getAll()), request<InventoryItem[]>(tx.objectStore('inventoryItems').getAll()),
    request<DensityReference[]>(tx.objectStore('densityReferences').getAll()), request<InventoryDensityBinding[]>(tx.objectStore('inventoryDensityBindings').getAll()),
    request<ImportBatch[]>(tx.objectStore('importBatches').getAll()), request<ImportRowOrigin[]>(tx.objectStore('importOrigins').getAll()),
  ]);
  return { ...meta, compounds, items, densityReferences, densityBindings, batches, origins };
}
