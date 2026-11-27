import type { ImportField } from '../../import/preview-types';

/** 目标字段的中文标签。仅影响展示，不参与任何化学判断。 */
export const fieldLabels: Readonly<Record<ImportField, string>> = {
  name: '试剂名称',
  nameZh: '中文名',
  nameEn: '英文名',
  aliases: '别名',
  cas: 'CAS 号',
  averageMolarMass: '平均摩尔质量',
  saltForm: '盐型',
  hydrationState: '水合状态',
  solvationState: '溶剂化状态',
  location: '库存位置',
  room: '房间',
  storage: '存放条件',
  brand: '品牌',
  supplier: '供应商',
  specification: '规格',
  batchNumber: '批号',
  bottleNumber: '瓶号',
  catalogNumber: '货号',
  purity: '纯度',
  purityMethod: '纯度方法',
  densityValue: '密度值',
  densityUnit: '密度单位',
  referenceTemperatureC: '参考温度',
  compositionCondition: '组成条件',
  densitySource: '密度来源',
  densityVerificationClaim: '密度核验声明',
  notes: '备注',
};

export function fieldLabel(target: ImportField): string {
  return fieldLabels[target] ?? target;
}

/** 严重级别展示文案。 */
export const severityLabels: Readonly<Record<'info' | 'warning' | 'review' | 'error', string>> = {
  info: '提示',
  warning: '警告',
  review: '待复核',
  error: '错误',
};

/** 行状态展示文案。 */
export const rowStatusLabels: Readonly<Record<'ready' | 'warning' | 'review' | 'blocked', string>> = {
  ready: '可预览',
  warning: '有警告',
  review: '待复核',
  blocked: '被阻止',
};

/** 位置候选来源展示文案。 */
export const locationOriginLabels: Readonly<Record<'row' | 'confirmed-sheet' | 'sheet-suggestion' | 'notes', string>> = {
  row: '行内位置',
  'confirmed-sheet': '已确认 Sheet 位置',
  'sheet-suggestion': 'Sheet 名建议',
  notes: '备注推断',
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function escapeHtml(value: string | null | undefined): string {
  if (value === null || value === undefined) return '';
  return value.replace(/[&<>"']/g, character => {
    const map: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    return map[character] ?? character;
  });
}
