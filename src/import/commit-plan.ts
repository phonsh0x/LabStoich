import type { Compound } from '../chemistry/types';
import type { InventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryItem } from '../inventory/types';
import type { ImportBatch, ImportOriginField, ImportRowOrigin, InventoryWritePlan } from '../storage/inventory-types';
import type { ImportCommitRecord, ImportCommitRow } from './commit-types';
import type { FieldEvidence, FieldMapping, ImportField, ImportPreview, SheetSelection } from './preview-types';
import type { ParsedWorkbook } from './types';

export function selectedSheets(workbook: ParsedWorkbook, selections: readonly SheetSelection[], mappings: readonly FieldMapping[]) {
  return workbook.sheets.flatMap(sheet => {
    const selection = selections.find(selection => selection.sheetId === sheet.sheetId);
    const mapping = mappings.find(mapping => mapping.sheetId === sheet.sheetId);
    if (!selection || !mapping) return [];
    const { sessionId: _sessionId, ...configured } = selection;
    return [{ sheetName: sheet.sheetName, selection: configured,
      mapping: { ...mapping, columns: [...mapping.columns].sort((a, b) => a.columnIndex - b.columnIndex) } }];
  });
}

const identityFields: readonly ImportField[] = ['name', 'nameZh', 'nameEn', 'aliases', 'cas', 'averageMolarMass', 'saltForm', 'hydrationState'];
function usedIdentityField(field: FieldEvidence, compound: Compound | null): boolean {
  if (!compound || field.state !== 'valid') return false;
  const { value } = field;
  switch (field.target) {
    case 'name': return value === compound.preferredName;
    case 'nameZh': return value === compound.nameZh || value === compound.preferredName;
    case 'nameEn': return value === compound.nameEn || value === compound.preferredName;
    case 'aliases': return typeof value === 'string' && value.split(/[;、\n]/)
      .map(alias => alias.trim()).filter(Boolean).every(alias => compound.aliases.includes(alias));
    case 'cas': return value === compound.cas;
    case 'averageMolarMass': return value === compound.averageMolarMass?.value;
    case 'saltForm': return value === compound.chemicalForm.saltForm;
    case 'hydrationState': return value === compound.chemicalForm.hydrationState;
    default: return false;
  }
}

const densityFields: readonly ImportField[] = ['densityValue', 'densityUnit', 'referenceTemperatureC', 'compositionCondition', 'densitySource', 'densityVerificationClaim'];

function usedField(field: FieldEvidence, item: InventoryItem, compound: Compound | null, binding: InventoryDensityBinding | null): boolean {
  if (field.state !== 'valid') return false;
  const { target, raw, value } = field;
  switch (target) {
    case 'name': case 'nameZh': case 'nameEn': return raw === item.originalImportName || usedIdentityField(field, compound);
    case 'aliases': case 'cas': case 'averageMolarMass': case 'saltForm': case 'hydrationState': return usedIdentityField(field, compound);
    case 'location': return raw === item.location?.rawText;
    case 'room': return value === item.location?.room;
    case 'storage': return value === item.location?.storage;
    case 'brand': case 'supplier': case 'specification': case 'notes': return raw === item[target];
    case 'batchNumber': case 'bottleNumber': return value === item[target];
    case 'purity': return item.purity != null && item.purity.kind !== 'other' && value === item.purity.value;
    case 'purityMethod': return item.purity != null && item.purity.kind !== 'other' && value === item.purity.method;
    case 'densityValue': return value === binding?.bottleDensity?.value;
    case 'densityUnit': return value === binding?.bottleDensity?.unit;
    case 'referenceTemperatureC': return value === binding?.bottleDensity?.referenceTemperatureC;
    case 'compositionCondition': return value === binding?.bottleDensity?.compositionCondition;
    case 'densitySource': return binding?.bottleDensity != null;
    default: return false;
  }
}

function fieldOrigin(field: FieldEvidence, accepted: boolean): ImportOriginField {
  return {
    target: field.target, columnIndex: field.columnIndex, raw: field.raw, value: field.value, unit: field.unit,
    sourceValueText: field.cell?.sourceValueText ?? null, displayText: field.cell?.displayText ?? null,
    ...(field.cell?.formula ? { formulaExpression: field.cell.formula.expression } : {}),
    decision: accepted ? 'accepted' : 'discarded',
    reason: accepted ? null : field.state === 'valid' ? 'not-adopted' : 'source-' + field.state,
  };
}

/** 只接收本次重验的预览，正式源 ID 及实体 ID 与临时会话无关。 */
export function buildImportWritePlan(
  workbook: ParsedWorkbook, sheets: ImportBatch['sheets'], preview: ImportPreview, requestId: string,
  planFingerprint: string, expectedInventoryRevision: number, importedAt: string,
): InventoryWritePlan & { readonly addBatch: ImportBatch } {
  const batchId = 'import:batch:' + planFingerprint;
  const sheetIndexes = new Map(sheets.map(({ selection }, index) => [selection.sheetId, index + 1]));
  const compounds: Compound[] = [], items: InventoryItem[] = [], bindings: InventoryDensityBinding[] = [];
  const origins: ImportRowOrigin[] = [], rows: ImportCommitRow[] = [];
  const linkedCompoundIds = new Set<string>();
  let skippedRowCount = 0;

  for (const row of preview.rows) {
    const { sheetId, rowNumber, sheetName } = row.source;
    if (sheetId === null || rowNumber === null || !row.decision) throw new Error('确认行缺少来源坐标或决定');
    if (row.decision.action === 'skip') {
      rows.push({ action: 'skip', sheetId, rowNumber });
      skippedRowCount++;
      continue;
    }
    const stableRow = planFingerprint + ':' + sheetIndexes.get(sheetId) + ':' + rowNumber;
    const candidate = row.itemCandidate;
    if (!row.canImport || candidate === null) throw new Error('确认行未通过预览验证');
    const compoundAction = row.decision.compound.action;
    const inventoryItemId = 'import:item:' + stableRow;
    const compoundId = compoundAction === 'create-compound' ? 'import:compound:' + stableRow : candidate.compoundId;
    const addOrigin = (entityType: ImportRowOrigin['entityType'], entityId: string, fields: readonly ImportOriginField[]) => {
      origins.push({ batchId, sheetId, sheetName, rowNumber, sourceId: entityId, entityId, entityType, fields });
    };

    let compound: Compound | null = null;
    if (compoundAction === 'create-compound') {
      const entry = row.compoundCandidate;
      if (!entry || !compoundId) throw new Error('缺少经确认的新化合物');
      compound = { ...entry, compoundId, dataSources: [{ ...entry.dataSources[0], sourceId: compoundId }] };
      compounds.push(compound);
    } else if (compoundId !== null) {
      linkedCompoundIds.add(compoundId);
    }
    const item: InventoryItem = {
      ...candidate, inventoryItemId, compoundId,
      dataSources: [{ ...candidate.dataSources[0], sourceId: inventoryItemId, importOrigin: { batchId, sheetName, rowNumber } }],
    };
    items.push(item);
    let binding: InventoryDensityBinding | null = null;
    if (row.densityBindingCandidate?.bottleDensity && compoundId !== null) {
      const id = 'import:bottle-density:' + stableRow;
      const entry = row.densityBindingCandidate.bottleDensity;
      binding = { inventoryItemId, referenceIds: [], bottleDensity: {
        ...entry, id, compoundId, dataSources: [{ ...entry.dataSources[0], sourceId: id }],
      } };
      bindings.push(binding);
    }
    const fields = row.fields.map(field => fieldOrigin(field, usedField(field, item, compound, binding)));
    addOrigin('inventory-item', inventoryItemId, fields);
    if (compound) {
      const identity = row.fields.filter(field => identityFields.includes(field.target))
        .map(field => fieldOrigin(field, usedIdentityField(field, compound)));
      addOrigin('compound', compound.compoundId, identity);
    }
    const bottleDensity = binding?.bottleDensity;
    if (bottleDensity) addOrigin('bottle-density', bottleDensity.id, fields.filter(field => densityFields.includes(field.target)));
    rows.push({ action: 'create-item', sheetId, rowNumber, inventoryItemId, compoundId, compoundAction,
      acknowledgedIssueCodes: [...new Set(row.decision.acknowledgedIssueCodes)].sort(),
      independentBottleReason: row.decision.independentBottleReason ?? null });
  }
  const commit: ImportCommitRecord = {
    sessionId: workbook.sessionId, inventoryRevisionBefore: expectedInventoryRevision,
    inventoryRevisionAfter: expectedInventoryRevision + 1, originCount: origins.length, rows,
    issues: [...preview.issues, ...preview.rows.flatMap(row => row.issues)],
  };
  const addBatch: ImportBatch = {
    schemaVersion: 1, batchId, requestId, planFingerprint, fileName: workbook.fileName, fileDigest: workbook.fileDigest.toLowerCase(),
    format: workbook.format, csvOptions: workbook.csvOptions, importedAt, sheets, commit,
    summary: { createdCompoundIds: compounds.map(value => value.compoundId), createdInventoryItemIds: items.map(value => value.inventoryItemId),
      linkedCompoundIds: [...linkedCompoundIds], skippedRowCount },
  };
  return { expectedInventoryRevision, addCompounds: compounds, addItems: items, addDensityBindings: bindings, addBatch, addOrigins: origins };
}
