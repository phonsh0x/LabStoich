import { openDatabase, INVENTORY_META_KEY } from '../../src/storage/database';
import { indexedDbStore, JOURNAL_KEY, serializeReactionDraft } from '../../src/storage/reaction-draft';
import { createInventoryRepository } from '../../src/storage/inventory-repository';
import { createFullBackupStorage, countBackupInventory } from '../../src/storage/full-backup-storage';
import { isolatedInventoryWritesAllowed, workbenchDatabaseName } from '../../src/ui/import/access';
import { LAYOUT_STORAGE_KEY, saveWidth } from '../../src/ui/model';
import { PREFERENCES_KEY, setSearchCollapsed } from '../../src/ui/preferences';
import { fullBackupFixture } from '../storage/full-backup-fixtures';
import { bottle } from '../storage/inventory-fixtures';

const layoutKey = LAYOUT_STORAGE_KEY, preferencesKey = PREFERENCES_KEY;
const rawLocal = () => ({ journal: localStorage.getItem(JOURNAL_KEY), layout: localStorage.getItem(layoutKey), preferences: localStorage.getItem(preferencesKey) });
function samples() {
  const data = fullBackupFixture();
  const draft = { ...data.reaction, reactionName: '合成标记恢复', revision: 2 };
  const layout = { ...data.layout, width: { ...data.layout.width, name: 333 } };
  const oldLayout = { ...data.layout, width: { ...data.layout.width, name: 377 } };
  const marker = { journalText: serializeReactionDraft(draft), layoutText: JSON.stringify({ version: 1, ...layout }),
    preferencesText: JSON.stringify({ version: 1, searchCollapsed: true }), inventoryRevision: 1 };
  const local = { journal: serializeReactionDraft({ ...draft, revision: 1 }), layout: JSON.stringify({ version: 1, ...oldLayout }),
    preferences: JSON.stringify({ version: 1, searchCollapsed: false }) };
  return { data, draft, marker, local };
}
export async function readState(name = workbenchDatabaseName()) {
  const db = await openDatabase(indexedDB, name);
  try {
    const drafts = await new Promise<Record<string, unknown>>((resolve, reject) => {
      const tx = db.transaction('drafts'), records: Record<string, unknown> = {};
      for (const key of ['current', 'before-restore', 'restore-pending']) {
        const read = tx.objectStore('drafts').get(key); read.onsuccess = () => { records[key] = read.result ?? null; };
      }
      const keys = tx.objectStore('drafts').getAllKeys(); keys.onsuccess = () => { records.markerPresent = keys.result.includes('restore-pending'); };
      tx.oncomplete = () => resolve(records); tx.onabort = () => reject(tx.error);
    });
    return { drafts, inventory: await createInventoryRepository(indexedDB, name).readInventoryArchive(), local: rawLocal() };
  } finally { db.close(); }
}
async function seed(name: string, kind: string) {
  if (!isolatedInventoryWritesAllowed()) throw new Error('仅允许隔离合成测试');
  const fixture = samples();
  const repo = createInventoryRepository(indexedDB, name);
  await repo.addInventoryItem(bottle('synthetic-protected', null, '合成库存保留'), 0);
  const marker: Record<string, unknown> = { ...fixture.marker };
  if (kind === 'legacy' || kind === 'legacy-null') { delete marker.preferencesText; delete marker.inventoryRevision; }
  if (kind === 'legacy-null') marker.layoutText = null;
  if (kind === 's01') { marker.layoutText = 'synthetic invalid layout JSON'; marker.preferencesText = 'synthetic invalid preferences JSON'; }
  if (kind === 'json-layout') marker.layoutText = '{';
  if (kind === 'type-layout') marker.layoutText = '[]';
  if (kind === 'fields-layout') marker.layoutText = '{"version":1,"preset":"custom"}';
  if (kind === 'json-preferences' || kind === 'ui-bad') marker.preferencesText = '{';
  if (kind === 'type-preferences') marker.preferencesText = 'null';
  if (kind === 'fields-preferences') marker.preferencesText = '{"version":1,"searchCollapsed":"yes"}';
  if (kind === 'config-version') marker.preferencesText = '{"version":99,"searchCollapsed":true}';
  if (kind === 'marker-version') marker.version = 99;
  if (kind === 'missing-layout') delete marker.layoutText;
  if (kind === 'partial-marker' || kind === 'ui-bad-missing') delete marker.inventoryRevision;
  if (kind === 'draft-mismatch') marker.journalText = serializeReactionDraft({ ...fixture.draft, revision: 3 });
  if (kind === 'inventory-mismatch') marker.inventoryRevision = 2;
  const db = await openDatabase(indexedDB, name);
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('drafts', 'readwrite'), store = tx.objectStore('drafts');
      store.put(kind === 'corrupt-draft' ? { ...fixture.draft, baselineReagentId: 'missing' } : fixture.draft, 'current');
      store.put({ draft: { ...fixture.draft, revision: 1 }, layoutText: fixture.local.layout }, 'before-restore');
      if (kind !== 'missing-marker') store.put(kind === 'null-marker' ? null : marker, 'restore-pending');
      tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
  return fixture;
}

export async function nativeCases() {
  const kinds = ['normal', 'legacy', 'legacy-null', 'missing-marker', 's01', 'json-layout', 'type-layout', 'fields-layout',
    'json-preferences', 'type-preferences', 'fields-preferences', 'config-version', 'marker-version', 'missing-layout', 'partial-marker',
    'draft-mismatch', 'inventory-mismatch', 'corrupt-draft', 'read-fail', 'write-first', 'write-partial', 'readback-fail',
    'delete-throw', 'delete-abort', 'persistent-read', 'persistent-write', 'null-marker'];
  const output = [];
  for (const kind of kinds) {
    const name = 'sec-fix-001-' + crypto.randomUUID(), fixture = await seed(name, kind);
    const before = await readState(name), values = new Map([[JOURNAL_KEY, fixture.local.journal], [layoutKey, fixture.local.layout], [preferencesKey, fixture.local.preferences]]);
    const calls: string[] = [];
    let fault = true, sets = 0;
    const storage = {
      getItem(key: string) {
        calls.push('get:' + key);
        if (fault && ['read-fail', 'persistent-read'].includes(kind)) throw new DOMException('synthetic read denied', 'SecurityError');
        if (fault && kind === 'readback-fail' && sets >= 3) return 'synthetic inconsistent readback';
        return values.get(key) ?? null;
      },
      setItem(key: string, value: string) {
        calls.push('set:' + key); sets++;
        if (fault && (kind === 'write-first' || kind === 'persistent-write' || kind === 'write-partial' && key === preferencesKey)) throw new DOMException('synthetic quota', 'QuotaExceededError');
        values.set(key, value);
      },
    };
    const originalDelete = IDBObjectStore.prototype.delete;
    IDBObjectStore.prototype.delete = function (this: IDBObjectStore, key) {
      if (fault && this.transaction.db.name === name && key === 'restore-pending') {
        if (kind === 'delete-throw') throw new DOMException('synthetic delete denied', 'InvalidStateError');
        const request = originalDelete.call(this, key);
        if (kind === 'delete-abort') request.addEventListener('success', () => this.transaction.abort());
        return request;
      }
      return originalDelete.call(this, key);
    };
    try {
      const errors: (string | null)[] = [];
      const attempts = kind.startsWith('persistent') ? 3 : 1;
      for (let i = 0; i < attempts; i++) {
        try { await indexedDbStore(indexedDB, name).recover!(storage, layoutKey, preferencesKey); errors.push(null); }
        catch (cause) { errors.push(String(cause)); }
      }
      const first = await readState(name), firstLocal = Object.fromEntries(values), firstCalls = [...calls];
      let inventoryWriteError: string | null = null;
      if (errors[0] !== null) {
        try { await createInventoryRepository(indexedDB, name).addInventoryItem(bottle('synthetic-blocked', null), 1); }
        catch (cause) { inventoryWriteError = String(cause); }
      }
      let retry: string | null = null;
      const transient = ['read-fail', 'write-first', 'write-partial', 'readback-fail', 'delete-throw', 'delete-abort'].includes(kind);
      if (transient) {
        fault = false;
        try { await indexedDbStore(indexedDB, name).recover!(storage, layoutKey, preferencesKey); }
        catch (cause) { retry = String(cause); }
      }
      const afterRetry = await readState(name);
      if (errors[0] === null || transient) {
        const beforeRepeat = JSON.stringify(Object.fromEntries(values));
        const callCount = calls.length;
        await indexedDbStore(indexedDB, name).recover!(storage, layoutKey, preferencesKey);
        if (beforeRepeat !== JSON.stringify(Object.fromEntries(values)) || callCount !== calls.length) throw new Error('已完成恢复仍重复写入辅助状态');
      }
      output.push({ kind, errors, inventoryWriteError, retry, before, first, firstLocal, firstCalls, afterRetry, finalLocal: Object.fromEntries(values), expected: fixture });
    } finally { IDBObjectStore.prototype.delete = originalDelete; }
  }
  return output;
}

export async function seedBootCase(kind: string) {
  const fixture = await seed(workbenchDatabaseName(), kind);
  localStorage.setItem(JOURNAL_KEY, fixture.local.journal);
  localStorage.setItem(layoutKey, fixture.local.layout);
  localStorage.setItem(preferencesKey, fixture.local.preferences);
  return { fixture, before: await readState() };
}
export async function blockedWrites() {
  const before = await readState(), errors: string[] = [];
  const { draft } = samples();
  const repository = createInventoryRepository(indexedDB, workbenchDatabaseName());
  const full = createFullBackupStorage(indexedDB, workbenchDatabaseName(), localStorage, layoutKey, preferencesKey);
  const operations = [() => indexedDbStore(indexedDB, workbenchDatabaseName()).write({ ...draft, revision: 3 }),
    () => repository.addInventoryItem(bottle('synthetic-must-not-write', null), before.inventory.inventoryRevision),
    () => full.replace(samples().data, { draft, inventoryRevision: before.inventory.inventoryRevision, local: before.local,
      inventory: countBackupInventory(before.inventory) })];
  for (const operation of operations) {
    try { await operation(); errors.push('UNEXPECTED SUCCESS'); } catch (cause) { errors.push(String(cause)); }
  }
  saveWidth('name', 399); setSearchCollapsed(true);
  return { before, after: await readState(), errors, metaKey: INVENTORY_META_KEY };
}
