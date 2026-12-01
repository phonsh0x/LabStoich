export const DATABASE_NAME = 'labstoich-reactions';
export const DATABASE_VERSION = 4;
export const ROUTE_STORE = 'synthesisRoutes';
export const REACTION_STORES = ['reactionWorkspace', 'reactionRecords'] as const;
export const INVENTORY_SCHEMA_VERSION = 1;
export const INVENTORY_STORES = [
  'compounds', 'inventoryItems', 'densityReferences', 'inventoryDensityBindings', 'importBatches', 'importOrigins', 'inventoryMeta',
] as const;
export const INVENTORY_META_KEY = 'state';

export class DatabaseOpenError extends Error {
  constructor(readonly code: 'unavailable' | 'blocked' | 'timeout' | 'incompatible' | 'upgrade-failed' | 'open-failed',
    message: string, cause?: unknown) {
    super(message, { cause });
  }
}

function upgradeDatabase(db: IDBDatabase, tx: IDBTransaction, oldVersion: number): void {
  if (oldVersion === 0) db.createObjectStore('drafts');
  if (oldVersion <= 1) {
    const drafts = tx.objectStore('drafts');
    if (drafts.keyPath !== null || drafts.autoIncrement) throw new Error('草稿仓库结构不兼容');
    db.createObjectStore('compounds', { keyPath: 'compoundId' }).createIndex('cas', 'cas');
    const items = db.createObjectStore('inventoryItems', { keyPath: 'inventoryItemId' });
    items.createIndex('compoundId', 'compoundId');
    items.createIndex('laboratoryId', 'laboratoryId');
    items.createIndex('locationRoom', ['laboratoryId', 'location.room']);
    const densities = db.createObjectStore('densityReferences', { keyPath: 'id' });
    densities.createIndex('compoundId', 'compoundId');
    db.createObjectStore('inventoryDensityBindings', { keyPath: 'inventoryItemId' })
      .createIndex('bottleDensityId', 'bottleDensity.id', { unique: true });
    const batches = db.createObjectStore('importBatches', { keyPath: 'batchId' });
    batches.createIndex('requestId', 'requestId', { unique: true });
    batches.createIndex('planFingerprint', 'planFingerprint', { unique: true });
    batches.createIndex('createdCompoundIds', 'summary.createdCompoundIds', { multiEntry: true });
    batches.createIndex('linkedCompoundIds', 'summary.linkedCompoundIds', { multiEntry: true });
    const origins = db.createObjectStore('importOrigins', { keyPath: ['batchId', 'sheetId', 'rowNumber', 'sourceId'] });
    origins.createIndex('batchId', 'batchId');
    origins.createIndex('entity', ['entityType', 'entityId']);
    origins.createIndex('entitySource', ['entityType', 'entityId', 'sourceId'], { unique: true });
    db.createObjectStore('inventoryMeta').add({ schemaVersion: INVENTORY_SCHEMA_VERSION, inventoryRevision: 0 }, INVENTORY_META_KEY);
  }
  if (oldVersion <= 2) {
    db.createObjectStore('reactionWorkspace');
    db.createObjectStore('reactionRecords', { keyPath: 'id' });
  }
  if (oldVersion <= 3) db.createObjectStore(ROUTE_STORE, { keyPath: 'id' });
}

/** 连接只在当前操作期间持有。收到升级通知时结束现有事务后关闭。 */
export function openDatabase(factory: IDBFactory | null | undefined, name = DATABASE_NAME): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!factory) {
      reject(new DatabaseOpenError('unavailable', 'IndexedDB 不可用，请检查浏览器的本地存储权限'));
      return;
    }
    let request: IDBOpenDBRequest;
    try { request = factory.open(name, DATABASE_VERSION); }
    catch (error) {
      reject(new DatabaseOpenError('unavailable', 'IndexedDB 无法打开，请检查浏览器的本地存储权限', error));
      return;
    }
    let expired = false;
    let upgradeFailure: unknown;
    const timeout = setTimeout(() => stop(new DatabaseOpenError('timeout', '本地数据库打开超时，请关闭其他 LabStoich 页面后重试')), 3000);
    function stop(error: DatabaseOpenError): void {
      expired = true;
      clearTimeout(timeout);
      reject(error);
      request.transaction?.abort();
    }
    request.onblocked = () => stop(new DatabaseOpenError('blocked', '数据库升级被其他页面阻塞，请关闭旧 LabStoich 标签页后重新打开'));
    request.onupgradeneeded = event => {
      const tx = request.transaction!;
      if (expired) { tx.abort(); return; }
      try { upgradeDatabase(request.result, tx, event.oldVersion); }
      catch (error) { upgradeFailure = error; tx.abort(); }
    };
    request.onerror = () => {
      clearTimeout(timeout);
      if (expired) return;
      const cause = request.error;
      if (cause?.name === 'VersionError') {
        reject(new DatabaseOpenError('incompatible', '本地数据库版本较新，请使用更新的 LabStoich 重新打开', cause));
      } else if (upgradeFailure !== undefined || cause?.name === 'AbortError') {
        reject(new DatabaseOpenError('upgrade-failed', '本地数据库升级失败，原数据库未改动，请重新打开页面重试', upgradeFailure ?? cause));
      } else {
        reject(new DatabaseOpenError('open-failed', '无法读取本地数据库，请检查浏览器的本地存储权限', cause));
      }
    };
    request.onsuccess = () => {
      clearTimeout(timeout);
      const db = request.result;
      db.onversionchange = () => db.close();
      if (expired) db.close();
      else resolve(db);
    };
  });
}
