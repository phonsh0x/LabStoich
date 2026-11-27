import { openDatabase } from '../../src/storage/database';
import { indexedDbStore, JOURNAL_KEY, serializeReactionDraft } from '../../src/storage/reaction-draft';
import { createInventoryRepository } from '../../src/storage/inventory-repository';
import { createBackup } from '../../src/storage/backup';
import { encodeFullBackup } from '../../src/storage/full-backup';
import { fullBackupFixture } from '../storage/full-backup-fixtures';
import { bottle } from '../storage/inventory-fixtures';
import { isolatedInventoryWritesAllowed, workbenchDatabaseName } from '../../src/ui/import/access';

async function markerRecord(name: string, marker?: object) {
  const db = await openDatabase(indexedDB, name);
  try {
    return await new Promise<unknown>((resolve, reject) => {
      const tx = db.transaction('drafts', marker ? 'readwrite' : 'readonly');
      const store = tx.objectStore('drafts');
      if (marker) { store.put(fullBackupFixture().reaction, 'current'); store.put(marker, 'restore-pending'); }
      const read = store.get('restore-pending');
      tx.oncomplete = () => resolve(read.result ?? null);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

export async function recoveryMarkerCases() {
  const results = [];
  for (const kind of ['bad-journal', 'partial-write', 'bad-config'] as const) {
    const name = 'sec-002-marker-' + crypto.randomUUID();
    const repo = createInventoryRepository(indexedDB, name);
    await repo.addInventoryItem(bottle('synthetic-preserved', null, '合成保留位置'), 0);
    const before = JSON.stringify(await repo.readInventoryArchive());
    const fixture = fullBackupFixture();
    const journalText = serializeReactionDraft(fixture.reaction);
    const layoutText = kind === 'bad-config' ? 'synthetic invalid layout JSON' : JSON.stringify({ version: 1, ...fixture.layout });
    const preferencesText = kind === 'bad-config' ? 'synthetic invalid preferences JSON' : JSON.stringify({ version: 1, ...fixture.preferences });
    const marker = { journalText: kind === 'bad-journal' ? '{}' : journalText, layoutText, preferencesText, inventoryRevision: 1 };
    await markerRecord(name, marker);
    const entries = new Map<string, string>();
    let failPreferences = kind === 'partial-write';
    const storage = { getItem: (key: string) => entries.get(key) ?? null, setItem(key: string, value: string) {
      if (key === 'sec-preferences' && failPreferences) throw new DOMException('synthetic quota', 'QuotaExceededError');
      entries.set(key, value);
    } };
    const store = indexedDbStore(indexedDB, name);
    let error: string | null = null;
    try { await store.recover!(storage, 'sec-layout', 'sec-preferences'); } catch (cause) { error = String(cause); }
    const pendingAfterFirst = await markerRecord(name);
    const firstWrites = Object.fromEntries(entries);
    if (kind === 'partial-write') { failPreferences = false; await store.recover!(storage, 'sec-layout', 'sec-preferences'); }
    results.push({ kind, error, pendingAfterFirst, firstWrites, pendingAfterRetry: await markerRecord(name),
      finalWrites: Object.fromEntries(entries), inventoryUnchanged: before === JSON.stringify(await repo.readInventoryArchive()),
      expected: { journal: journalText, layout: layoutText, preferences: preferencesText }, journalKey: JOURNAL_KEY });
  }
  return results;
}

export function maliciousReactionBackup(payload: string) {
  const { reaction, layout } = fullBackupFixture();
  const reagents = reaction.reagents.map(row => ({ ...row, name: payload, cas: payload, bottle: payload, note: payload }));
  for (const key of layout.order) layout.visible[key] = true;
  return JSON.stringify(createBackup({ ...reaction, reactionName: payload, reagents }, layout));
}

export async function fullBackupText() { return (await encodeFullBackup(fullBackupFixture())).json; }

export async function seedMaliciousInventory(payload: string) {
  if (!isolatedInventoryWritesAllowed()) throw new Error('安全测试只能在隔离模式写入');
  const repository = createInventoryRepository(indexedDB, workbenchDatabaseName());
  const item = bottle('sec-002-xss-bottle', null, payload);
  await repository.addInventoryItem({ ...item, originalImportName: payload, notes: payload,
    dataSources: [{ ...item.dataSources[0]!, reference: payload }] }, await repository.getInventoryRevision());
}
