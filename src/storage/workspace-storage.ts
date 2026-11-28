import { allocateName, initialWorkspace, reactionRecord, type ReactionRecord, type WorkspaceHead, type WorkspaceSnapshot } from '../history/workspace';
import { REACTION_STORES } from './database';
import { inventoryTransactions, request } from './inventory-transactions';
import { parseReactionDraft, serializeReactionDraft, type ReactionDraft } from './reaction-draft';
import { parseWorkspace } from './workspace-validation';

const key = 'state';
export const workspaceStores = ['drafts', ...REACTION_STORES] as const;

export function bumpWorkspace(head: WorkspaceHead): void {
  if (!Number.isSafeInteger(head.revision + 1)) throw new Error('工作区修订已达上限');
  head.revision++;
}

export async function readWorkspace(tx: IDBTransaction): Promise<WorkspaceSnapshot | null> {
  const [head, records] = await Promise.all([
    request(tx.objectStore('reactionWorkspace').get(key)), request(tx.objectStore('reactionRecords').getAll()),
  ]);
  if (head === undefined && !records.length) return null;
  return parseWorkspace({ head, records });
}

export function saveWorkspace(tx: IDBTransaction, next: WorkspaceSnapshot, previous: WorkspaceSnapshot | null): void {
  parseWorkspace(next);
  const records = tx.objectStore('reactionRecords');
  const former = new Map(previous?.records.map(row => [row.id, row]));
  for (const row of next.records) {
    const old = former.get(row.id);
    if (!old || JSON.stringify(old) !== JSON.stringify(row)) records.put(row);
    former.delete(row.id);
  }
  for (const orphan of former.keys()) records.delete(orphan);
  tx.objectStore('reactionWorkspace').put(next.head, key);
}

/** 活动草稿保存时只更新一条历史记录，与 drafts/current 共用事务。 */
export function queueActiveDraft(tx: IDBTransaction, draft: ReactionDraft, fail: (error: unknown) => void): void {
  const workspace = tx.objectStore('reactionWorkspace'), records = tx.objectStore('reactionRecords');
  const head = workspace.get(key) as IDBRequest<WorkspaceHead | undefined>;
  const active = records.get(draft.reactionId) as IDBRequest<ReactionRecord | undefined>;
  let reads = 0;
  const update = () => {
    if (++reads !== 2 || head.result === undefined) return;
    try {
      const current = active.result;
      if (head.result.activeId !== draft.reactionId || !current) throw new Error('活动反应已切换，请重新打开');
      const old = parseReactionDraft(current.draft);
      if (old.revision > draft.revision || (old.revision === draft.revision && serializeReactionDraft(old) !== serializeReactionDraft(draft))) {
        throw new Error('反应存在较新或冲突数据，拒绝覆盖');
      }
      if (old.revision !== draft.revision) {
        records.put({ ...current, draft });
        bumpWorkspace(head.result);
        workspace.put(head.result, key);
      }
    } catch (error) { fail(error); }
  };
  head.onsuccess = active.onsuccess = update;
}

export function workspaceRepository(factory: IDBFactory, databaseName: string) {
  const run = inventoryTransactions(factory, databaseName);
  return {
    load: () => run(REACTION_STORES, 'readonly', readWorkspace),
    initialize: (draft: ReactionDraft, legacy: boolean) => run(workspaceStores, 'readwrite', async tx => {
      const drafts = tx.objectStore('drafts');
      const [previous, pending] = await Promise.all([readWorkspace(tx), request(drafts.get('restore-pending'))]);
      if (pending !== undefined) throw new Error('存在未同步的恢复记录');
      if (previous) {
        const active = previous.records.find(item => item.id === previous.head.activeId)!;
        if (active.id !== draft.reactionId || active.draft.revision > draft.revision
          || (active.draft.revision === draft.revision && serializeReactionDraft(active.draft) !== serializeReactionDraft(draft))) {
          throw new Error('活动指针与反应草稿冲突，已保留原数据');
        }
        return previous;
      }
      const now = new Date();
      const next = initialWorkspace(draft, now.toISOString());
      if (!legacy) {
        const renamed = { ...draft, reactionName: allocateName(next.head, next.head.projects[0]!, now) };
        next.records[0] = reactionRecord(renamed, { projectId: next.head.projects[0]!.id, seriesId: null }, now.toISOString());
      }
      saveWorkspace(tx, next, null);
      drafts.put(next.records[0]!.draft, 'current');
      return next;
    }, { durability: 'strict' }),
    mutate: (expected: ReactionDraft, change: (data: WorkspaceSnapshot) => void) => run(workspaceStores, 'readwrite', async tx => {
      const drafts = tx.objectStore('drafts');
      const [previous, raw, pending] = await Promise.all([
        readWorkspace(tx), request(drafts.get('current')), request(drafts.get('restore-pending')),
      ]);
      if (pending !== undefined || !previous || previous.head.activeId !== expected.reactionId
         || serializeReactionDraft(parseReactionDraft(raw)) !== serializeReactionDraft(expected)) {
        throw new Error('当前反应已变更或待恢复，请重新打开');
      }
      const next = structuredClone(previous);
      change(next);
      bumpWorkspace(next.head);
      saveWorkspace(tx, next, previous);
      const active = next.records.find(row => row.id === next.head.activeId)!.draft;
      const switched = next.head.activeId !== previous.head.activeId;
      if (switched) {
        drafts.put(active, 'current');
        drafts.put({ journalText: serializeReactionDraft(active), layoutText: null }, 'restore-pending');
      }
      return { next, active, switched };
    }, { durability: 'strict' }),
  };
}
