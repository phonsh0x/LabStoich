import type { LayoutState } from '../ui/model';
import { validExperiment, type Experiment } from '../history/experiment';
import { parseBackupLayout } from './layout-validation';
export { parseBackupLayout } from './layout-validation';
import { parseReactionDraft } from './reaction-draft';
import type { DraftAutosave, DraftStore, ReactionDraft } from './reaction-draft';

// 当前仅小型反应表，10MiB/32层为文件解析资源边界，不是化学数值限制。
export const MAX_BACKUP_BYTES = 10 * 1024 * 1024;
export interface BackupFile {
  readonly format: 'LabStoich-Backup';
  readonly formatVersion: 1 | 4 | 6 | 8 | 10;
  readonly createdAt: string;
  readonly applicationVersion: string;
  readonly data: { readonly reaction: ReactionDraft; readonly layout: LayoutState | null; readonly experiment?: Experiment };
}
export const backupObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
export function backupKeys(v: Record<string, unknown>, allowed: readonly string[]): void {
  if (Object.keys(v).some(k => !allowed.includes(k)) || allowed.some(k => !Object.hasOwn(v, k))) throw new Error('备份字段缺失或不受支持');
}
function inspect(value: unknown): void {
  const stack: { value: unknown; depth: number }[] = [{ value, depth: 0 }];
  while (stack.length) {
    const item = stack.pop()!;
    if (item.depth > 32) throw new Error('备份嵌套过深（最多32层）');
    if (item.value !== null && typeof item.value === 'object') {
      for (const [key, child] of Object.entries(item.value)) {
        if (['__proto__', 'prototype', 'constructor'].includes(key)) throw new Error('备份含危险对象属性');
        stack.push({ value: child, depth: item.depth + 1 });
      }
    }
  }
}
export function parseBackupReaction(value: unknown): ReactionDraft {
  if (!backupObject(value)) throw new Error('备份草稿无效');
  const fields = ['schemaVersion', 'reactionId', 'reactionName', 'reagents', 'baselineReagentId', 'updatedAt', 'revision'];
  backupKeys(value, Object.hasOwn(value, 'plan') ? [...fields, 'plan'] : fields);
  const reaction = parseReactionDraft(value);
  for (const row of reaction.reagents) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(row.id)) throw new Error('试剂ID格式不安全');
    if (Object.keys(row.rawInputs).some(k => !['mw', 'eq', 'purity', 'density', 'temp', 'actualMassMg', 'actualVolumeUL'].includes(k))) throw new Error('草稿输入字段未知');
  }
  return reaction;
}

export function parseBackup(json: string): BackupFile {
  if (!json.trim()) throw new Error('备份文件为空');
  if (new TextEncoder().encode(json).length > MAX_BACKUP_BYTES) throw new Error('备份超过10MiB限制');
  return parseLegacyBackup(JSON.parse(json));
}

export function parseLegacyBackup(value: unknown): BackupFile {
  inspect(value);
  if (!backupObject(value)) throw new Error('备份根结构无效');
  backupKeys(value, ['format', 'formatVersion', 'createdAt', 'applicationVersion', 'data']);
  if (value.format !== 'LabStoich-Backup' || (value.formatVersion !== 1 && value.formatVersion !== 4 && value.formatVersion !== 6 && value.formatVersion !== 8 && value.formatVersion !== 10)) throw new Error('不支持的备份格式或版本');
  if (typeof value.createdAt !== 'string' || !Number.isFinite(Date.parse(value.createdAt)) || typeof value.applicationVersion !== 'string' || !value.applicationVersion.trim() || !backupObject(value.data)) throw new Error('备份元数据无效');
  const singleRoute = value.formatVersion === 10;
  backupKeys(value.data, singleRoute ? ['reaction', 'layout', 'experiment'] : ['reaction', 'layout']);
  const experiment = value.data.experiment;
  if (singleRoute && (!validExperiment(experiment) || !experiment.routeSnapshot)) throw new Error('单反应路线快照无效');
  const reaction = parseBackupReaction(value.data.reaction);
  if (value.formatVersion === 1 && reaction.schemaVersion !== 1 || (value.formatVersion === 6) !== (reaction.schemaVersion === 3)
      || !singleRoute && (value.formatVersion === 8) !== (reaction.schemaVersion === 4)) {
    throw new Error('反应草稿需要相应版本的备份');
  }
  return { format: 'LabStoich-Backup', formatVersion: value.formatVersion, createdAt: value.createdAt, applicationVersion: value.applicationVersion,
    data: { reaction, layout: value.data.layout === null ? null : parseBackupLayout(value.data.layout),
      ...(singleRoute && validExperiment(experiment) ? { experiment } : {}) } };
}
export function createBackup(reaction: ReactionDraft, layout: LayoutState, createdAt = new Date().toISOString(), experiment?: Experiment): BackupFile {
  return parseBackup(JSON.stringify({ format: 'LabStoich-Backup', formatVersion: experiment?.routeSnapshot ? 10 : reaction.schemaVersion === 4 ? 8 : reaction.schemaVersion === 3 ? 6 : reaction.schemaVersion === 2 ? 4 : 1,
    createdAt, applicationVersion: experiment?.routeSnapshot ? '1.5.0' : reaction.schemaVersion === 4 ? '1.4.0' : '0.0.0',
    data: { reaction, layout, ...(experiment?.routeSnapshot ? { experiment } : {}) } }));
}
/** UTC时间，文件名不含冒号；与createdAt统一时区。 */
export function backupFilename(createdAt: string, full = false): string {
  return `LabStoich-${full ? 'FullBackup' : 'Backup'}-${new Date(createdAt).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15)}.json`;
}

export async function commitBackup(backup: BackupFile, revision: number, store: DraftStore, saver: DraftAutosave, storage: Storage, layoutKey: string): Promise<{ draft: ReactionDraft; synchronizationError: string | null }> {
  await saver.flushStrict();
  if (!store.replace || !store.recover) throw new Error('本地存储不支持安全恢复');
  const draft = parseReactionDraft({ ...backup.data.reaction, revision, updatedAt: new Date().toISOString() });
  const layoutText = backup.data.layout === null ? null : JSON.stringify({ version: 1, ...backup.data.layout });
  await store.replace(draft, layoutText, storage.getItem(layoutKey));
  try { await store.recover(storage, layoutKey); return { draft, synchronizationError: null }; }
  catch (error) { return { draft, synchronizationError: String(error) }; }
}
