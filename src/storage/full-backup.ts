import { backupKeys, backupObject, MAX_BACKUP_BYTES, parseBackupLayout, parseBackupReaction, parseLegacyBackup, type BackupFile } from './backup';
import { DATABASE_VERSION } from './database';
import { validateInventoryArchive } from './inventory-integrity';
import type { InventoryArchive } from './inventory-types';
import type { ReactionDraft } from './reaction-draft';
import type { LayoutState } from '../ui/model';
import type { WorkspaceSnapshot } from '../history/workspace';
import { parseWorkspace } from './workspace-validation';
import { serializeReactionDraft } from './reaction-draft';
import { requireRouteArchive, type RouteEvidence } from './route-evidence';

export const MAX_FULL_BACKUP_BYTES = 64 * 1024 * 1024;
const encoder = new TextEncoder();

export interface FullBackupData {
  readonly reaction: ReactionDraft;
  readonly layout: LayoutState;
  readonly preferences: { readonly searchCollapsed: boolean };
  readonly inventory: InventoryArchive;
  readonly workspace?: WorkspaceSnapshot;
  readonly routes?: RouteEvidence[];
}

interface FullBackupPayload {
  readonly format: 'LabStoich-Backup';
  readonly formatVersion: 2 | 3 | 5 | 7 | 9;
  readonly kind: 'full';
  readonly applicationVersion: string;
  readonly databaseVersion: 2 | 3 | typeof DATABASE_VERSION;
  readonly createdAt: string;
  readonly data: FullBackupData;
}

export interface FullBackupFile extends FullBackupPayload {
  readonly integrity: { readonly algorithm: 'SHA-256'; readonly digest: string };
}

export type WorkbenchBackupFile = BackupFile | FullBackupFile;

function inspect(value: unknown, depth = 0): boolean {
  if (depth > 32) throw new Error('备份嵌套过深（最多32层）');
  if (typeof value === 'string') {
    if (value.length > 32_767) throw new Error('备份字符串超过 32,767 字符限制');
    return false;
  }
  if (typeof value === 'number' && Number.isFinite(value)) return Object.is(value, -0);
  if (value === null || typeof value === 'boolean') return false;
  let signedZero = false;
  if (Array.isArray(value)) {
    for (const child of value) if (inspect(child, depth + 1)) signedZero = true;
    return signedZero;
  }
  if (!backupObject(value) || Object.getPrototypeOf(value) !== Object.prototype) throw new Error('备份包含不可无损保存的数据');
  for (const key of Object.keys(value)) {
    if (key.length > 512 || key === '__proto__' || key === 'constructor' || key === 'prototype') throw new Error('备份含危险或超长对象属性');
    if (inspect(value[key], depth + 1)) signedZero = true;
  }
  return signedZero;
}

// 先约束 JSON 结构再交给解析器，避免异常嵌套或短元素数组造成过量分配。
function checkJsonSize(json: string, envelopeSeparators = 0): void {
  let depth = 0, separators = envelopeSeparators, quoted = false;
  for (let index = 0; index < json.length; index++) {
    const char = json.charCodeAt(index);
    if (quoted) {
      if (char === 92) index++;
      else if (char === 34) quoted = false;
    } else if (char === 34) quoted = true;
    else if (char === 91 || char === 123) {
      if (++depth > 32) throw new Error('备份嵌套过深（最多32层）');
    } else if (char === 93 || char === 125) depth--;
    else if ((char === 44 || char === 58) && ++separators > 6_000_000) throw new Error('备份的 JSON 元素数量超过限制');
  }
}

function isoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
}

export function validateFullBackupData(value: unknown): FullBackupData {
  if (!backupObject(value)) throw new Error('完整备份数据无效');
  const fields = ['reaction', 'layout', 'preferences', 'inventory'];
  backupKeys(value, [...fields, ...['workspace', 'routes'].filter(key => Object.hasOwn(value, key))]);
  const reaction = parseBackupReaction(value.reaction);
  const layout = parseBackupLayout(value.layout);
  if (!backupObject(value.preferences) || typeof value.preferences.searchCollapsed !== 'boolean') throw new Error('侧栏配置无效');
  backupKeys(value.preferences, ['searchCollapsed']);
  if (!backupObject(value.inventory)) throw new Error('库存结构无效');
  backupKeys(value.inventory, ['schemaVersion', 'inventoryRevision', 'compounds', 'items', 'densityReferences', 'densityBindings', 'batches', 'origins']);
  const inventory = value.inventory as unknown as InventoryArchive;
  validateInventoryArchive(inventory);
  const workspace = Object.hasOwn(value, 'workspace') ? parseWorkspace(value.workspace) : undefined;
  if (workspace && (workspace.head.activeId !== reaction.reactionId || serializeReactionDraft(reaction) !==
      serializeReactionDraft(workspace.records.find(row => row.id === workspace.head.activeId)!.draft))) {
    throw new Error('完整备份的活动反应与项目记录不一致');
  }
  const routes = requireRouteArchive(value.routes, workspace?.head.routes ?? []);
  if (Object.hasOwn(value, 'routes') && !routes.length) throw new Error('完整备份路线段为空');
  return { reaction, layout, preferences: { searchCollapsed: value.preferences.searchCollapsed }, inventory,
    ...(workspace ? { workspace } : {}), ...(routes.length ? { routes } : {}) };
}

function serializePayload(payload: FullBackupPayload, signedZero: boolean): string {
  if (!signedZero) return JSON.stringify(payload);
  // JSON 支持 -0。保留该值，避免导出把结构合法的数值静默改写。
  return JSON.stringify(payload, (_key, value: unknown) => {
    if (!Object.is(value, -0)) return value;
    const rawJSON = (JSON as JSON & { rawJSON?: (text: string) => unknown }).rawJSON;
    if (!rawJSON) throw new Error('浏览器不支持无损导出带符号的零');
    return rawJSON('-0');
  });
}

async function digest(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  if (!globalThis.crypto?.subtle) throw new Error('当前来源不支持 SHA-256，请使用安全来源打开工作台');
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function encodeFullBackup(data: FullBackupData, createdAt = new Date().toISOString()) {
  const payload: FullBackupPayload = {
    format: 'LabStoich-Backup', formatVersion: routeFields(data) ? 9 : chemistryFields(data) ? 7 : workspaceFields(data) ? 5 : catalogFields(data) ? 3 : 2,
    kind: 'full', applicationVersion: routeFields(data) ? '1.5.0' : chemistryFields(data) ? '1.4.0' : workspaceFields(data) ? '1.3.0' : '0.0.0',
    databaseVersion: routeFields(data) ? DATABASE_VERSION : workspaceFields(data) ? 3 : 2, createdAt, data,
  };
  if (!isoTimestamp(createdAt)) throw new Error('备份创建时间无效');
  const start = performance.now();
  const signedZero = inspect(payload);
  validateFullBackupData(data);
  const validated = performance.now();
  const serialized = serializePayload(payload, signedZero);
  // 预留附加 integrity 字段及其内部的 5 个逗号和冒号。
  checkJsonSize(serialized, 5);
  const bytes = encoder.encode(serialized);
  const tail = ',"integrity":{"algorithm":"SHA-256","digest":"';
  if (bytes.length + tail.length + 64 + 2 > MAX_FULL_BACKUP_BYTES) throw new Error('完整备份超过 64 MiB 限制');
  const serializedAt = performance.now();
  const checksum = await digest(bytes);
  const json = serialized.slice(0, -1) + tail + checksum + '"}}';
  return { createdAt, json, validationMs: validated - start, serializationMs: serializedAt - validated, checksumMs: performance.now() - serializedAt };
}

export async function parseWorkbenchBackup(json: string): Promise<WorkbenchBackupFile> {
  if (json.length > MAX_FULL_BACKUP_BYTES) throw new Error('备份超过 64 MiB 限制');
  const byteLength = encoder.encode(json).length;
  if (byteLength > MAX_FULL_BACKUP_BYTES) throw new Error('备份超过 64 MiB 限制');
  if (!json.trim()) throw new Error('备份文件为空');
  checkJsonSize(json);
  const value: unknown = JSON.parse(json);
  if (!backupObject(value) || value.format !== 'LabStoich-Backup') throw new Error('不支持的备份格式');
  if (value.formatVersion === 1 || value.formatVersion === 4 || value.formatVersion === 6 || value.formatVersion === 8 || value.formatVersion === 10) {
    if (byteLength > MAX_BACKUP_BYTES) throw new Error('反应备份超过10MiB限制');
    return parseLegacyBackup(value);
  }
  if (value.formatVersion !== 2 && value.formatVersion !== 3 && value.formatVersion !== 5 && value.formatVersion !== 7 && value.formatVersion !== 9) throw new Error('不支持的备份版本');
  backupKeys(value, ['format', 'formatVersion', 'kind', 'applicationVersion', 'databaseVersion', 'createdAt', 'data', 'integrity']);
  if (value.databaseVersion !== (value.formatVersion === 9 ? DATABASE_VERSION : value.formatVersion >= 5 ? 3 : 2) || value.kind !== 'full'
    || typeof value.applicationVersion !== 'string' || !value.applicationVersion.trim()
    || !isoTimestamp(value.createdAt)) throw new Error('完整备份元数据或数据库版本无效');
  const signedZero = inspect(value);
  const { integrity, ...unverified } = value;
  if (!backupObject(integrity) || integrity.algorithm !== 'SHA-256' || typeof integrity.digest !== 'string'
    || !/^[0-9a-f]{64}$/.test(integrity.digest)) throw new Error('完整备份校验信息无效');
  backupKeys(integrity, ['algorithm', 'digest']);
  const payload = unverified as unknown as FullBackupPayload;
  if (await digest(encoder.encode(serializePayload(payload, signedZero))) !== integrity.digest) throw new Error('SHA-256 校验不匹配，文件可能已损坏');
  const data = validateFullBackupData(payload.data);
  if ((value.formatVersion === 9) !== routeFields(data)
    || value.formatVersion !== 9 && (value.formatVersion === 7) !== chemistryFields(data)
    || (value.formatVersion >= 5) !== workspaceFields(data)) throw new Error('工作区字段需要相应版本的完整备份');
  if (value.formatVersion === 2 && catalogFields(data)) throw new Error('化合物库字段需要新版完整备份');
  return { ...payload, integrity: { algorithm: 'SHA-256', digest: integrity.digest }, data };
}

function catalogFields(data: FullBackupData): boolean {
  return data.reaction.schemaVersion === 2 || data.inventory.compounds.some(compound => compound.catalogCategories !== undefined);
}

const workspaceFields = (data: FullBackupData) => !!data.workspace || data.reaction.schemaVersion >= 3;

const routeFields = (data: FullBackupData) => Boolean(data.workspace?.head.routes?.length
  || data.workspace?.records.some(row => row.experiment.routeSnapshot));

function chemistryFields(data: FullBackupData) {
  return !!data.workspace?.head.recipes || data.reaction.schemaVersion === 4 || !!data.workspace?.records.some(row => row.draft.schemaVersion === 4 || !!row.experiment.yieldSetup || !!row.experiment.productMassPurity || !!row.experiment.automaticProductMmol || !!row.experiment.recipeUses)
    || !!data.workspace?.head.templates.some(row => row.draft.schemaVersion === 4 || !!row.experiment.yieldSetup || !!row.experiment.productMassPurity || !!row.experiment.automaticProductMmol || !!row.experiment.recipeUses);
}
