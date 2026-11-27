import { INVENTORY_SCHEMA_VERSION } from './database';
import { parseBackupLayout } from './layout-validation';

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
function keys(value: Record<string, unknown>, expected: readonly string[]): void {
  if (Object.keys(value).length !== expected.length || expected.some(key => !Object.hasOwn(value, key))) throw new Error('恢复标记字段缺失或不受支持');
}
function config(text: string, label: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text); }
  catch (cause) { throw new Error(`${label}配置JSON损坏`, { cause }); }
  if (!object(value)) throw new Error(`${label}配置类型无效`);
  if (value.version !== 1) throw new Error(`${label}配置版本不受支持`);
  return value;
}

export class RecoveryReplayError extends Error {
  constructor(phase: string, cause: unknown) {
    const detail = cause instanceof Error ? `${cause.name}: ${cause.message}` : '未知存储异常';
    super(`恢复异常（${phase}）：${detail}。待恢复数据和恢复标记已保留；自动写入已停止，请勿清理浏览器数据`, { cause });
  }
}

/** 只接受既有两种无独立版本字段的标记；全部验证完成前不接触辅助存储。 */
export function validateRestoreMarker(value: unknown, currentJournal: string, inventoryState: unknown, preferencesKey?: string) {
  if (!object(value)) throw new Error('恢复标记结构无效');
  if (Object.hasOwn(value, 'version') || Object.hasOwn(value, 'schemaVersion')) throw new Error('恢复标记版本不受支持（当前协议无独立版本字段）');
  const full = Object.hasOwn(value, 'preferencesText') || Object.hasOwn(value, 'inventoryRevision');
  keys(value, full ? ['journalText', 'layoutText', 'preferencesText', 'inventoryRevision'] : ['journalText', 'layoutText']);
  if (typeof value.journalText !== 'string' || value.journalText !== currentJournal) throw new Error('恢复同步记录损坏，草稿与标记不一致');
  if (value.layoutText !== null && typeof value.layoutText !== 'string') throw new Error('待恢复布局缺失或类型无效');
  if (full && value.layoutText === null) throw new Error('完整恢复标记缺少布局');
  if (typeof value.layoutText === 'string') {
    const { version: _version, ...layout } = config(value.layoutText, '布局');
    try { parseBackupLayout(layout); }
    catch (cause) { throw new Error('布局配置字段无效', { cause }); }
  }
  if (full) {
    if (!preferencesKey || typeof value.preferencesText !== 'string') throw new Error('待同步的侧栏配置缺失或类型无效');
    const preferences = config(value.preferencesText, '侧栏');
    keys(preferences, ['version', 'searchCollapsed']);
    if (typeof preferences.searchCollapsed !== 'boolean') throw new Error('侧栏配置字段无效');
    if (!Number.isSafeInteger(value.inventoryRevision) || (value.inventoryRevision as number) < 1
      || !object(inventoryState) || Object.keys(inventoryState).length !== 2
      || inventoryState.schemaVersion !== INVENTORY_SCHEMA_VERSION || inventoryState.inventoryRevision !== value.inventoryRevision) {
      throw new Error('恢复标记与当前库存修订不一致');
    }
  }
  return { journalText: value.journalText, layoutText: value.layoutText,
    preferencesText: full ? value.preferencesText as string : null };
}
