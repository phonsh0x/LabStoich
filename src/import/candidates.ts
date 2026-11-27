import { validateDensityReference } from '../chemistry/density-reference';
import type { Compound, CompoundDataField, DensityReferenceField } from '../chemistry/types';
import { validateCompound } from '../chemistry/validation';
import { validateInventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryDataField, InventoryItem, InventoryPurity } from '../inventory/types';
import { validateInventoryItem } from '../inventory/validation';
import { interpretField, isUnknownText } from './interpret';
import type { CompoundIdentity, FieldMapping, ImportField, ImportIssue, LocationEvidence, SheetSelection } from './preview-types';
import type { ImportSourceCoordinate, ParsedRow } from './types';

const emptyLocation = { rawText: null, room: null, storage: null };
export const comparisonText = (value: string | null | undefined) => (value ?? '').normalize('NFKC').trim().toLowerCase();

export function candidateCompound(id: string, identity: CompoundIdentity, reference: string) {
  const fields: [CompoundDataField, ...CompoundDataField[]] = ['preferredName'];
  if (identity.nameZh != null) fields.push('nameZh');
  if (identity.nameEn != null) fields.push('nameEn');
  if (identity.aliases?.length) fields.push('aliases');
  if (identity.cas != null) fields.push('cas');
  if (identity.averageMolarMass != null) fields.push('averageMolarMass');
  if (identity.chemicalForm?.saltForm != null || identity.chemicalForm?.hydrationState != null) fields.push('chemicalForm');
  const result = validateCompound({
    ...identity, compoundId: id, verificationStatus: 'unverified',
    dataSources: [{ sourceId: id, kind: 'user-input', reference, fields }],
  });
  return result.status === 'success' ? result.compound : null;
}

export function stageRow(
  row: ParsedRow, source: ImportSourceCoordinate, rowKey: string, selection: SheetSelection, mapping: FieldMapping, purityHeaderClaim: 'hplc-area-percent' | 'assay-percent' | null,
) {
  const columns = new Map(mapping.columns.map(entry => [entry.target, entry.columnIndex]));
  const cells = new Map(row.cells.map(cell => [cell.columnIndex, cell]));
  const issues: ImportIssue[] = [];
  const report = (code: string, severity: ImportIssue['severity'], message: string, field?: ImportField) => {
    issues.push({ code, severity, message, source, fieldPath: field ?? null, columnIndex: field ? columns.get(field) ?? null : null });
  };
  const unitIndex = columns.get('densityUnit');
  const unitCell = unitIndex === undefined ? undefined : cells.get(unitIndex);
  const rowDensityUnit = unitCell && unitCell.kind !== 'blank' && unitCell.raw !== null && (typeof unitCell.raw !== 'string' || !isUnknownText(unitCell.raw))
    ? (unitCell.kind === 'text' ? String(unitCell.raw).normalize('NFKC').trim() : '?') : null;
  const fields = mapping.columns.map(({ target, columnIndex }) =>
    interpretField(mapping, target, columnIndex, cells.get(columnIndex) ?? null, source, report, rowDensityUnit));
  const byField = new Map(fields.map(field => [field.target, field]));
  const string = (key: ImportField) => {
    const field = byField.get(key);
    return field?.state === 'valid' && typeof field.value === 'string' ? field.value : null;
  };
  const number = (key: ImportField) => {
    const field = byField.get(key);
    return field?.state === 'valid' && typeof field.value === 'number' ? field.value : null;
  };
  const rawText = (key: ImportField) => {
    const field = byField.get(key);
    return field?.state === 'valid' && typeof field.raw === 'string' ? field.raw : null;
  };
  const name = string('name') ?? string('nameZh') ?? string('nameEn');
  const originalName = rawText('name') ?? rawText('nameZh') ?? rawText('nameEn');
  if (!name) report('missing-name', 'error', '缺少有效试剂名称。', columns.has('name') ? 'name' : columns.has('nameZh') ? 'nameZh' : 'nameEn');
  const molarMass = number('averageMolarMass');
  const identity: CompoundIdentity | null = name ? {
    preferredName: name, nameZh: string('nameZh'), nameEn: string('nameEn'),
    aliases: [...new Set((string('aliases') ?? '').split(/[;、\n]/).map(alias => alias.trim()).filter(Boolean))],
    cas: string('cas'), chemicalForm: { saltForm: string('saltForm'), hydrationState: string('hydrationState') },
    averageMolarMass: molarMass === null ? null : { kind: 'average', unit: 'g/mol', value: molarMass },
  } : null;
  const ref = JSON.stringify([source.fileName, source.sheetId, source.sheetName, source.rowNumber]);
  // 溶剂化信息当前只作证据，避免丢失已知身份差异后创建不完整身份。
  const solvation = string('solvationState');
  if (solvation) report('solvation-unmodeled', 'review', '溶剂化形态保留为源证据，当前可跳过或保留未关联。', 'solvationState');
  const compoundCandidate = identity && !solvation ? candidateCompound('preview:compound:' + rowKey, identity, ref) : null;
  if (identity && !solvation && !compoundCandidate) report('invalid-compound-candidate', 'review', '映射身份未通过 Compound 校验。');

  const locations: LocationEvidence[] = [];
  const rowLocation = { rawText: rawText('location'), room: string('room'), storage: string('storage') };
  if (Object.values(rowLocation).some(Boolean)) locations.push({ origin: 'row', location: rowLocation });
  const confirmed = selection.confirmedLocation;
  if (confirmed) locations.push({ origin: 'confirmed-sheet', location: confirmed });
  if (source.sheetName) locations.push({ origin: 'sheet-suggestion', location: { ...emptyLocation, rawText: source.sheetName } });
  const notes = rawText('notes');
  if (notes) locations.push({ origin: 'notes', location: { ...emptyLocation, rawText: notes } });
  for (const property of ['rawText', 'room', 'storage'] as const) {
    if (rowLocation[property] && confirmed?.[property] && comparisonText(rowLocation[property]) !== comparisonText(confirmed[property])) {
      report('location-conflict', 'review', '行位置与已确认的整表位置不同，确认后才采用行值。', property === 'rawText' ? 'location' : property);
    }
  }
  const location = locations[0]?.origin === 'row' ? rowLocation : confirmed;
  const purityField = byField.get('purity');
  const purityValue = number('purity');
  let purity: InventoryPurity | null = null;
  const method = string('purityMethod');
  const purityTypeConflict = (purityHeaderClaim !== null && mapping.purityKind !== purityHeaderClaim)
    || (mapping.purityKind === 'mass-percent' && /\bHPLC\b/i.test(method ?? ''));
  if (purityValue !== null && purityTypeConflict && purityField?.raw != null) {
    report('purity-type-conflict', 'review', '所选纯度类型与入口标识或检测方法冲突，保留为未分类声明。', 'purity');
    purity = { kind: 'other', description: String(purityField.raw) };
  } else if (purityValue !== null && mapping.purityKind !== 'unknown') {
    purity = { kind: mapping.purityKind, value: purityValue, unit: 'percent', method };
  } else if (purityField?.state === 'unconfirmed' && purityField.raw !== null) {
    purity = { kind: 'other', description: String(purityField.raw) };
  }
  const itemFields = {
    laboratoryId: selection.laboratoryId, originalImportName: originalName, location,
    brand: rawText('brand'), supplier: rawText('supplier'), specification: rawText('specification'),
    batchNumber: string('batchNumber'), bottleNumber: string('bottleNumber'), purity, notes,
  };
  const itemSourceFields: [InventoryDataField, ...InventoryDataField[]] = ['inventoryItemId'];
  for (const key of Object.keys(itemFields) as (keyof typeof itemFields)[]) {
    if (itemFields[key] !== null) itemSourceFields.push(key);
  }
  const inventoryItemId = 'preview:item:' + rowKey;
  const candidate: InventoryItem = {
    inventoryItemId, compoundId: null, ...itemFields, verificationStatus: 'unverified',
    dataSources: [{ sourceId: inventoryItemId, kind: 'user-input', reference: ref, fields: itemSourceFields }],
  };
  const validated = name ? validateInventoryItem(candidate, new Set()) : null;
  if (validated?.status === 'error') {
    for (const error of validated.errors) report(error.code, 'error', '库存候选未通过校验。', error.path.split('.')[1] as ImportField);
  }
  const item = validated?.status === 'success' ? validated.item : null;
  const density = number('densityValue');
  const densitySource = string('densitySource');
  const compositionCondition = string('compositionCondition');
  const referenceTemperatureC = number('referenceTemperatureC');
  if (byField.get('densityValue')?.state === 'valid' && (!densitySource || !compositionCondition)) {
    report('density-conditions-missing', 'warning', '密度缺少来源或组成，原文保留，暂不生成物性候选。', 'densityValue');
  }
  if (density !== null && referenceTemperatureC === null) {
    report('density-temperature-unknown', 'info', '密度参考温度未知，保留为空。', 'referenceTemperatureC');
  }
  const densityComplete = density !== null && densitySource && compositionCondition
    && byField.get('referenceTemperatureC')?.state !== 'invalid';
  function densityFor(associatedCompound: Compound | null) {
    if (!densityComplete || !associatedCompound || !item) return { bottleDensityCandidate: null, densityBindingCandidate: null };
    const densityFields: [DensityReferenceField, ...DensityReferenceField[]] = ['value', 'compositionCondition'];
    if (referenceTemperatureC !== null) densityFields.push('referenceTemperatureC');
    const result = validateDensityReference({
      id: 'preview:density:' + rowKey, compoundId: associatedCompound.compoundId, value: density, unit: 'g/mL',
      referenceTemperatureC, applicableTemperatureRangeC: null, compositionCondition,
      verificationStatus: 'unverified', notes: null,
      dataSources: [{ kind: 'user-input', sourceId: 'preview:density-source:' + rowKey,
        reference: JSON.stringify([ref, densitySource]), fields: densityFields }],
    });
    if (result.status !== 'success') return { bottleDensityCandidate: null, densityBindingCandidate: null };
    const binding = validateInventoryDensityBinding({
      inventoryItemId: item.inventoryItemId, referenceIds: [], bottleDensity: result.densityReference,
    }, { compounds: [associatedCompound], items: [linkedItem(item, associatedCompound)], references: [] });
    return binding.status === 'success'
      ? { bottleDensityCandidate: result.densityReference, densityBindingCandidate: binding.binding }
      : { bottleDensityCandidate: null, densityBindingCandidate: null };
  }
  return { fields, identity, locations, issues, report, ref, item, compoundCandidate, densityFor, densityComplete,
    catalogNumber: string('catalogNumber') };
}

export function linkedItem(item: InventoryItem, compound: Compound | null): InventoryItem {
  if (!compound) return item;
  const [source] = item.dataSources;
  return { ...item, compoundId: compound.compoundId,
    dataSources: [{ ...source, fields: ['compoundId', ...source.fields] }] };
}
