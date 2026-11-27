import { importLimits } from './limits';
import { importFields, type ColumnMapping, type FieldMapping, type ImportField } from './preview-types';
import type { ParsedSheet } from './types';

const normalizeHeader = (value: string) => value.normalize('NFKC').toLowerCase().replace(/[\s_\-:：]/g, '');
const labels: Partial<Record<ImportField, readonly string[]>> = {
  name: ['试剂名称', '名称', '化合物名称', '化学品名称', '品名', '试剂名', 'name', 'compound', 'compound name', '药品名称', 'reagent', 'chemical name', 'reagent name'],
  nameZh: ['中文名', '中文名称', 'chinese name', 'name zh'],
  nameEn: ['英文名', '英文名称', 'english name', 'name en'],
  aliases: ['别名', '同义名', 'aliases', 'synonyms'],
  cas: ['CAS', 'CAS No.', 'CAS No', 'CAS Number', 'CAS号', 'CAS编号', '登记号'],
  averageMolarMass: ['分子量', '相对分子质量', '平均摩尔质量', 'MW', 'MW (g/mol)', 'molecular weight', 'molar mass', 'molar mass (g/mol)'],
  saltForm: ['盐型', 'salt form'],
  hydrationState: ['水合状态', 'hydration state'],
  solvationState: ['溶剂化状态', 'solvation state'],
  location: ['位置', '存放位置', '库存位置', '存储位置', '储存位置', 'location', 'storage location'],
  room: ['房间', '库房', '房间号', 'room'],
  storage: ['区域', '存储区域', '储存区域', '货架', '柜号', 'storage area', '冰箱', 'cabinet', 'shelf', 'storage'],
  brand: ['品牌', 'brand', 'manufacturer', '厂商', '厂家'],
  supplier: ['供应商', 'supplier', 'vendor'],
  specification: ['规格', '包装规格', '净含量', 'specification', 'spec', 'pack size'],
  batchNumber: ['批号', '批次', 'batch', 'batch no', 'lot', 'lot number'],
  bottleNumber: ['瓶号', '容器编号', 'bottle number', 'bottle id', 'container id'],
  catalogNumber: ['货号', '产品编号', 'catalog number', 'catalog no', 'sku'],
  purity: ['纯度', '纯度(%)', 'purity', 'purity (%)', 'HPLC纯度', 'HPLC purity', 'assay', '含量'],
  purityMethod: ['纯度方法', '检测方法', 'purity method', 'assay method'],
  densityValue: ['密度', '密度(g/mL)', 'density', 'density (g/mL)'],
  densityUnit: ['密度单位', 'density unit'],
  referenceTemperatureC: ['参考温度', '密度参考温度', 'reference temperature', 'reference temperature (°C)'],
  compositionCondition: ['适用组成', '组成条件', 'composition', 'composition condition'],
  densitySource: ['密度来源', 'density source'],
  densityVerificationClaim: ['密度核验状态', 'density verification'],
  notes: ['备注', '说明', 'notes', 'remarks', 'comments'],
};
const headerTargets = new Map(Object.entries(labels).flatMap(([target, names]) =>
  names.map(name => [normalizeHeader(name), target as ImportField] as const)));

export interface MappingProblem {
  readonly code: 'invalid-mapping' | 'source-column-conflict' | 'target-field-conflict';
  readonly columnIndex: number | null;
  readonly target: ImportField | null;
}

export function checkFieldMapping(mapping: FieldMapping): readonly MappingProblem[] {
  const problems: MappingProblem[] = [];
  const usedColumns = new Set<number>();
  const usedTargets = new Set<ImportField>();
  const validOptions = (mapping.averageMolarMassUnit == null || mapping.averageMolarMassUnit === 'g/mol')
    && ['mass-percent', 'hplc-area-percent', 'assay-percent', 'unknown'].includes(mapping.purityKind)
    && (mapping.purityScale === null || mapping.purityScale === 'percent' || mapping.purityScale === 'fraction')
    && (mapping.densityUnit === null || mapping.densityUnit === 'g/mL');
  if (!validOptions || !Array.isArray(mapping.columns) || mapping.columns.length > importFields.length) {
    return [{ code: 'invalid-mapping', columnIndex: null, target: null }];
  }
  for (const entry of mapping.columns) {
    if (!entry || !importFields.includes(entry.target) || !Number.isInteger(entry.columnIndex)
      || entry.columnIndex < 1 || entry.columnIndex > importLimits.columns) {
      problems.push({ code: 'invalid-mapping', columnIndex: null, target: null });
      continue;
    }
    const { target, columnIndex } = entry;
    if (usedColumns.has(columnIndex)) problems.push({ code: 'source-column-conflict', columnIndex, target });
    if (usedTargets.has(target)) problems.push({ code: 'target-field-conflict', columnIndex, target });
    usedColumns.add(columnIndex);
    usedTargets.add(target);
  }
  return problems;
}

/** 建议仅用于编辑映射。冲突建议必须人工选定，UI 也可清空或重新应用建议。 */
export function recommendFieldMapping(sheet: ParsedSheet, headerRows: readonly number[]) {
  const selected = new Set(headerRows);
  const suggestions: (ColumnMapping & { readonly label: string; readonly rowNumber: number })[] = [];
  for (const row of sheet.rows) {
    if (!selected.has(row.rowNumber)) continue;
    for (const cell of row.cells) {
      if (cell.kind !== 'text' || typeof cell.raw !== 'string') continue;
      const target = headerTargets.get(normalizeHeader(cell.raw));
      if (target && !suggestions.some(entry => entry.target === target && entry.columnIndex === cell.columnIndex)) {
        suggestions.push({ target, columnIndex: cell.columnIndex, label: cell.raw, rowNumber: row.rowNumber });
      }
    }
  }
  const columns = suggestions.filter((entry, index) => !suggestions.some((other, otherIndex) => index !== otherIndex
    && (entry.target === other.target || entry.columnIndex === other.columnIndex)))
    .map(({ target, columnIndex }) => ({ target, columnIndex }));
  return { suggestions, columns };
}
