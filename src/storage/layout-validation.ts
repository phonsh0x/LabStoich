import { COLUMNS, isPresetId } from '../ui/model';
import type { LayoutState } from '../ui/model';

const object = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: readonly string[]) => {
  if (Object.keys(v).some(k => !allowed.includes(k)) || allowed.some(k => !Object.hasOwn(v, k))) throw new Error('备份字段缺失或不受支持');
};

/** 备份与恢复重放共享同一布局契约，不执行容错回退或持久化。 */
export function parseBackupLayout(value: unknown): LayoutState {
  if (!object(value)) throw new Error('布局配置无效');
  keys(value, ['preset', 'order', 'visible', 'width']);
  const ids = COLUMNS.map(c => c.id);
  if (typeof value.preset !== 'string' || !isPresetId(value.preset) || !Array.isArray(value.order) || value.order.length !== ids.length || new Set(value.order).size !== ids.length || !value.order.every(k => ids.includes(k)) || !object(value.visible) || !object(value.width)) throw new Error('布局顺序或字段无效');
  keys(value.visible, ids); keys(value.width, ids);
  for (const col of COLUMNS) {
    const width = value.width[col.id];
    if (typeof value.visible[col.id] !== 'boolean' || typeof width !== 'number' || !Number.isFinite(width) || width < col.minWidth || width > 720) throw new Error('布局显隐或列宽无效');
  }
  if (!Object.values(value.visible).some(Boolean)) throw new Error('至少保留一列');
  return structuredClone(value) as unknown as LayoutState;
}
