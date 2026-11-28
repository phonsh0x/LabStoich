import { INVENTORY_META_KEY, openDatabase } from './database';
import { RecoveryReplayError, validateRestoreMarker } from './restore-marker';
export { DATABASE_NAME } from './database';
import { validSolution } from '../calculator/commercial-solution';
import type { ReagentRow } from '../ui/model';
import { validPlan, type ReactionPlan } from '../history/reaction-plan';
import { queueActiveDraft, workspaceStores } from './workspace-storage';

export interface ReactionDraft {
  readonly schemaVersion: 1 | 2 | 3 | 4;
  readonly plan?: ReactionPlan;
  readonly reactionId: string;
  readonly reactionName: string;
  readonly reagents: readonly ReagentRow[];
  readonly baselineReagentId: string | null;
  readonly updatedAt: string;
  readonly revision: number;
}
const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const nullableNumber = (v: unknown) => v === null || typeof v === 'number' && Number.isFinite(v);
/** 草稿结构验证，不是计算有效性/物性核验；保留负值、0、null及非法数字原文。 */
export function parseReactionDraft(value: unknown): ReactionDraft {
  if (!object(value)) throw new Error('反应草稿损坏');
  if (value.schemaVersion !== 1 && value.schemaVersion !== 2 && value.schemaVersion !== 3 && value.schemaVersion !== 4) throw new Error('不支持的反应数据版本，原数据已保留');
  JSON.stringify(value, (_key, item: unknown) => {
    if (item === undefined || typeof item === 'number' && !Number.isFinite(item)) throw new Error('草稿包含不可无损保存的值');
    return item;
  });
  if (!text(value.reactionId) || typeof value.reactionName !== 'string' || !Number.isSafeInteger(value.revision) || (value.revision as number) < 1 || typeof value.updatedAt !== 'string' || !Number.isFinite(Date.parse(value.updatedAt))) throw new Error('反应草稿元数据损坏');
  if (!Array.isArray(value.reagents) || value.reagents.length === 0) throw new Error('反应试剂行损坏');
  const ids = new Set<string>();
  for (const [index, row] of value.reagents.entries()) {
    const bad = () => { throw new Error(`反应试剂行[${index}]结构损坏，原数据已保留`); };
    if (!object(row) || !text(row.id) || ids.has(row.id)) bad();
    const r = row as Record<string, unknown>;
    if (Object.keys(r).some(k => !['id', 'inventoryItemId', 'name', 'cas', 'bottle', 'note', 'mw', 'eq', 'purity', 'density', 'temp', 'actualMassMg', 'actualVolumeUL', 'mode', 'purityKind', 'rawInputs', 'densitySelection', 'compoundReference', 'solution', 'formulaSnapshot'].includes(k))) bad();
    if (Object.hasOwn(r, 'formulaSnapshot')) {
      const formula = r.formulaSnapshot;
      if (value.schemaVersion !== 4 || !object(formula) || Object.keys(formula).length !== 2
        || !text(formula.formula) || formula.formula.length > 512 || !text(formula.source) || formula.source.length > 1024) bad();
    }
    if (Object.hasOwn(r, 'solution') && (value.schemaVersion !== 4 || !validSolution(r.solution))) bad();
    if (Object.hasOwn(r, 'compoundReference')) {
      const ref = r.compoundReference;
      if (value.schemaVersion === 1 || !object(ref) || Object.keys(ref).some(k => !['id', 'source', 'density'].includes(k))
        || !text(ref.id) || ref.id.length > 512 || !text(ref.source) || ref.source.length > 8192) bad();
      if (object(ref) && Object.hasOwn(ref, 'density')) {
        const entry = ref.density;
        if (!object(entry) || Object.keys(entry).length !== 3 || !text(entry.source) || entry.source.length > 8192
          || !text(entry.condition) || entry.condition.length > 1024 || typeof entry.temperatureC !== 'number'
          || !Number.isFinite(entry.temperatureC) || typeof r.density !== 'number' || r.density <= 0) bad();
      }
    }
    ids.add(r.id as string);
    for (const key of ['name', 'cas', 'bottle', 'note']) if (typeof r[key] !== 'string') bad();
    for (const key of ['mw', 'eq', 'purity', 'density', 'temp', 'actualMassMg', 'actualVolumeUL']) if (!nullableNumber(r[key])) bad();
    if (r.inventoryItemId !== null && !text(r.inventoryItemId)) bad();
    if (!['mass', 'volume'].includes(r.mode as string) || !['unknown', 'mass-percent', 'hplc-area-percent', 'assay-percent'].includes(r.purityKind as string)) bad();
    if (!object(r.rawInputs) || !Object.values(r.rawInputs).every(v => typeof v === 'string')) bad();
    const d = r.densitySelection;
    if (!object(d) || !['manual', 'inventory'].includes(d.kind as string)) bad();
    if (object(d) && d.kind === 'inventory') {
      // 保存未解析/错误的选择，不以物性校验拒绝整张草稿；最小结构确保恢复后可安全调用正式解析器。
      if (!object(d.binding) || !text(d.binding.inventoryItemId) || !object(d.context) || !['compounds', 'items', 'references'].every(k => Array.isArray((d.context as Record<string, unknown>)[k])) || !object(d.request)) bad();
    }
  }
  if (value.baselineReagentId !== null && (!text(value.baselineReagentId) || !ids.has(value.baselineReagentId))) throw new Error('基准试剂关联损坏');
  if (value.schemaVersion === 2 && !value.reagents.some(row => object(row) && Object.hasOwn(row, 'compoundReference'))) {
    throw new Error('新版草稿缺少化合物身份关联');
  }
  if (value.schemaVersion === 3 && !Object.hasOwn(value, 'plan')
    || Object.hasOwn(value, 'plan') && (value.schemaVersion < 3 || !validPlan(value.plan, ids, value.baselineReagentId))) {
    throw new Error('反应计划规模或固定投料数据损坏');
  }
  if (value.schemaVersion !== 4 && object(value.plan) && Object.hasOwn(value.plan, 'concentration')) {
    throw new Error('反应浓度计划需要新版草稿');
  }
  return structuredClone(value) as unknown as ReactionDraft;
}
/** BACKUP-001复用的版本化JSON边界；当前不提供导入覆盖UI。 */
export const serializeReactionDraft = (draft: ReactionDraft): string => JSON.stringify(parseReactionDraft(draft));
export const decodeReactionDraft = (json: string): ReactionDraft => parseReactionDraft(JSON.parse(json) as unknown);

export interface DraftStore {
  read(): Promise<unknown>;
  write(draft: ReactionDraft): Promise<void>;
  replace?(draft: ReactionDraft, layoutText: string | null, previousLayoutText: string | null): Promise<void>;
  recover?(storage: Pick<Storage, 'getItem' | 'setItem'>, layoutKey: string, preferencesKey?: string): Promise<void>;
}
export const JOURNAL_KEY = 'labstoich.reaction.recovery.v1';
/** 草稿读写只访问drafts；恢复重放另读取inventoryMeta核对完整标记。 */
export function indexedDbStore(factory: IDBFactory, name?: string): DraftStore {
  const open = () => openDatabase(factory, name);
  async function transaction(mode: IDBTransactionMode, draft?: ReactionDraft, replacement?: { layoutText: string | null; previousLayoutText: string | null }): Promise<unknown> {
    const db = await open();
    try { return await new Promise((resolve, reject) => {
      const tx = db.transaction(draft ? workspaceStores : 'drafts', mode), store = tx.objectStore('drafts');
      let value: unknown, failure: unknown;
      const read = store.get('current');
      const marker = store.get('restore-pending');
      read.onsuccess = () => { value = read.result; };
      marker.onsuccess = () => {
        if (draft) {
          try {
            if (marker.result !== undefined) throw new Error('上次恢复尚待同步，请重新打开页面');
            if (value !== undefined) {
              const old = parseReactionDraft(value);
              if (old.revision > draft.revision || old.revision === draft.revision && serializeReactionDraft(old) !== serializeReactionDraft(draft)) throw new Error('存在较新或冲突数据，拒绝覆盖');
            }
            if (replacement) {
              store.put({ draft: value ?? null, layoutText: replacement.previousLayoutText }, 'before-restore');
              store.put({ journalText: serializeReactionDraft(draft), layoutText: replacement.layoutText }, 'restore-pending');
            }
            store.put(draft, 'current');
            queueActiveDraft(tx, draft, error => { failure = error; tx.abort(); });
          } catch (error) { failure = error; tx.abort(); }
        }
      };
      tx.oncomplete = () => resolve(value);
      tx.onabort = tx.onerror = () => reject(failure ?? tx.error ?? new Error('本地存储事务失败'));
    }); } finally { db.close(); }
  }
  return {
    read: () => transaction('readonly'),
    write: async draft => { await transaction('readwrite', parseReactionDraft(draft)); },
    replace: async (draft, layoutText, previousLayoutText) => { await transaction('readwrite', parseReactionDraft(draft), { layoutText, previousLayoutText }); },
    recover: async (storage, layoutKey, preferencesKey) => {
      const db = await open();
      try { await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(['drafts', 'inventoryMeta'], 'readwrite'), store = tx.objectStore('drafts');
        let failure: unknown;
        const current = store.get('current'), marker = store.get('restore-pending');
        const inventory = tx.objectStore('inventoryMeta').get(INVENTORY_META_KEY);
        let reads = 0;
        const replay = () => {
          if (++reads !== 3) return;
          if (marker.result === undefined) return;
          let phase = '校验恢复记录';
          try {
            const m = validateRestoreMarker(marker.result, serializeReactionDraft(parseReactionDraft(current.result)), inventory.result, preferencesKey);
            const writes: [string, string][] = [[JOURNAL_KEY, m.journalText]];
            if (m.layoutText !== null) writes.push([layoutKey, m.layoutText]);
            if (m.preferencesText !== null) writes.push([preferencesKey!, m.preferencesText]);
            if (writes.some(([key]) => !key) || new Set(writes.map(([key]) => key)).size !== writes.length) throw new Error('恢复配置存储键冲突');
            phase = '读取辅助存储';
            for (const [key] of writes) storage.getItem(key);
            phase = '同步辅助存储';
            for (const [key, value] of writes) storage.setItem(key, value);
            phase = '核对辅助存储';
            for (const [key, value] of writes) if (storage.getItem(key) !== value) throw new Error('辅助配置写入后读取不一致');
            phase = '清理恢复标记';
            const remove = store.delete('restore-pending');
            remove.onerror = () => { failure = new RecoveryReplayError(phase, remove.error); };
          } catch (error) { failure = new RecoveryReplayError(phase, error); tx.abort(); }
        };
        current.onsuccess = marker.onsuccess = inventory.onsuccess = replay;
        tx.oncomplete = () => resolve();
        tx.onabort = tx.onerror = () => reject(failure ?? new RecoveryReplayError('恢复事务', tx.error));
      }); } finally { db.close(); }
    },
  };
}

export async function loadReactionDraft(store: DraftStore, journal: Pick<Storage, 'getItem'>): Promise<ReactionDraft | null> {
  const raw = journal.getItem(JOURNAL_KEY); // 读取失败也禁止默认数据覆盖。
  return reconcileReactionDraft(await store.read(), raw);
}

export function reconcileReactionDraft(saved: unknown, raw: string | null): ReactionDraft | null {
  const db = saved === undefined ? null : parseReactionDraft(saved);
  const pending = raw === null ? null : decodeReactionDraft(raw);
  if (db && pending && (db.reactionId !== pending.reactionId || db.revision === pending.revision && serializeReactionDraft(db) !== serializeReactionDraft(pending))) throw new Error('恢复日志与数据库冲突，原数据已保留');
  return pending && (!db || pending.revision > db.revision) ? pending : db;
}

export type SaveState = 'dirty' | 'saving' | 'saved' | 'failed';
/** 单编辑页内串行写入；同步日志先保住关闭前未完成的防抖输入。 */
export class DraftAutosave {
  private pending: ReactionDraft | null = null;
  private running: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  closeSafe = true;
  constructor(private readonly store: DraftStore, private readonly journal: Pick<Storage, 'setItem'>, private readonly status: (state: SaveState, detail?: string) => void, private readonly delay = 350) {}
  changed(draft: ReactionDraft): void {
    try { this.pending = parseReactionDraft(draft); }
    catch (error) { this.invalidate(String(error)); return; }
    try { this.journal.setItem(JOURNAL_KEY, serializeReactionDraft(draft)); this.closeSafe = true; this.status('dirty'); }
    catch { this.closeSafe = false; this.status('failed', '关闭前恢复日志写入失败，存在未保存修改'); }
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { void this.flush(); }, this.delay);
  }
  invalidate(detail: string): void {
    clearTimeout(this.timer);
    this.pending = null;
    this.closeSafe = false;
    this.status('failed', detail);
  }
  flush(): Promise<void> {
    clearTimeout(this.timer);
    if (this.running) return this.running;
    this.running = this.drain().finally(() => { this.running = null; });
    return this.running;
  }
  async flushStrict(): Promise<void> {
    await this.flush();
    if (this.pending !== null || !this.closeSafe) throw new Error('当前修改尚未成功保存，不能覆盖；请先导出备份或处理保存错误');
  }
  private async drain(): Promise<void> {
    while (this.pending) {
      const draft = this.pending;
      this.status('saving');
      try { await this.store.write(draft); }
      catch (error) { this.status('failed', error instanceof Error ? error.message : '本地写入失败'); return; }
      if (this.pending === draft) { this.pending = null; this.closeSafe = true; this.status('saved'); }
    }
  }
}
