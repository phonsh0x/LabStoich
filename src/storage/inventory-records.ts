import type { ImportCommitRecord } from '../import/commit-types';
import { checkFieldMapping } from '../import/mapping';
import { importFields, type FieldMapping, type ImportField, type SheetSelection } from '../import/preview-types';
import type { CellValue, ParsedWorkbook } from '../import/types';

export interface ImportBatch {
  readonly schemaVersion: 1;
  readonly batchId: string;
  readonly requestId: string;
  readonly planFingerprint: string;
  readonly fileName: string;
  readonly fileDigest: string;
  readonly format: ParsedWorkbook['format'];
  readonly csvOptions: ParsedWorkbook['csvOptions'];
  readonly importedAt: string;
  readonly sheets: readonly {
    readonly sheetName: string | null;
    readonly selection: Omit<SheetSelection, 'sessionId'>;
    readonly mapping: FieldMapping;
  }[];
  readonly commit?: ImportCommitRecord;
  readonly summary: {
    readonly createdCompoundIds: readonly string[];
    readonly createdInventoryItemIds: readonly string[];
    readonly linkedCompoundIds: readonly string[];
    readonly skippedRowCount: number;
  };
}

export type ImportEntity = 'compound' | 'inventory-item' | 'density-reference' | 'bottle-density';

export interface ImportOriginField {
  readonly target: ImportField;
  readonly columnIndex: number;
  readonly raw: CellValue;
  readonly sourceValueText: string | null;
  readonly displayText: string | null;
  readonly formulaExpression?: string | null;
  readonly value: string | number | null;
  readonly unit: string | null;
  readonly decision: 'accepted' | 'discarded';
  readonly reason: string | null;
}

export interface ImportRowOrigin {
  readonly batchId: string;
  readonly sheetId: string;
  readonly sheetName: string | null;
  readonly rowNumber: number;
  readonly sourceId: string;
  readonly entityType: ImportEntity;
  readonly entityId: string;
  readonly fields: readonly ImportOriginField[];
}

export const id = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
export const natural = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const positive = (value: unknown): value is number => natural(value) && value > 0;
const nullableText = (value: unknown): value is string | null => value === null || typeof value === 'string';
const digest = (value: unknown) => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const values = (list: unknown): list is readonly string[] => Array.isArray(list) && list.every(id) && new Set(list).size === list.length;

export const fieldsOnly = (value: unknown, allowed: readonly string[]) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).every(key => allowed.includes(key));

export function validImportBatch(batch: ImportBatch): boolean {
  if (!fieldsOnly(batch, ['schemaVersion', 'batchId', 'requestId', 'planFingerprint', 'fileName', 'fileDigest', 'format', 'csvOptions', 'importedAt', 'sheets', 'summary', 'commit'])
    || batch?.schemaVersion !== 1 || !id(batch.batchId) || !id(batch.requestId) || !digest(batch.planFingerprint)
    || !id(batch.fileName) || /[\\/]/.test(batch.fileName) || !digest(batch.fileDigest) || !id(batch.importedAt)) return false;
  const date = new Date(batch.importedAt);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== batch.importedAt) return false;
  if (batch.format === 'csv') {
    if (!batch.csvOptions || !fieldsOnly(batch.csvOptions, ['encoding', 'delimiter']) || !['utf-8', 'gbk', 'gb18030'].includes(batch.csvOptions.encoding)
      || ![',', ';', '\t'].includes(batch.csvOptions.delimiter)) return false;
  } else if (batch.format !== 'xlsx' || batch.csvOptions !== null) return false;
  if (!Array.isArray(batch.sheets) || batch.sheets.length < 1 || batch.sheets.length > 32) return false;
  const sheetIds = new Set<string>();
  for (const sheet of batch.sheets as ImportBatch['sheets']) {
    const selection = sheet?.selection;
    const mapping = sheet?.mapping;
    if (!selection || !mapping || !fieldsOnly(sheet, ['sheetName', 'selection', 'mapping'])
      || !fieldsOnly(selection, ['sheetId', 'headerRow', 'additionalHeaderRows', 'firstDataRow', 'lastDataRow', 'laboratoryId', 'confirmedLocation'])
      || !fieldsOnly(mapping, ['sheetId', 'columns', 'averageMolarMassUnit', 'purityKind', 'purityScale', 'densityUnit'])
      || !id(selection.sheetId) || selection.sheetId !== mapping.sheetId || sheetIds.has(selection.sheetId)
      || (batch.format === 'csv' ? sheet.sheetName !== null : !id(sheet.sheetName))
      || !positive(selection.firstDataRow) || (selection.lastDataRow !== null
        && (!positive(selection.lastDataRow) || selection.lastDataRow < selection.firstDataRow))
      || (selection.laboratoryId !== null && !id(selection.laboratoryId)) || checkFieldMapping(mapping).length > 0
      || !mapping.columns.every(column => fieldsOnly(column, ['target', 'columnIndex']))
      || !mapping.columns.some(column => ['name', 'nameZh', 'nameEn'].includes(column.target))) return false;
    const location = selection.confirmedLocation;
    if (location !== null && (!location || !fieldsOnly(location, ['rawText', 'room', 'storage']) || ![location.rawText, location.room, location.storage].every(value => value === null || id(value))
      || ![location.rawText, location.room, location.storage].some(id))) return false;
    const headers = selection.additionalHeaderRows ?? [];
    if (!Array.isArray(headers) || headers.length > 16
      || (selection.headerRow === null ? headers.length !== 0
        : ![selection.headerRow, ...headers].every(row => positive(row) && row < selection.firstDataRow)
          || new Set([selection.headerRow, ...headers]).size !== headers.length + 1)) return false;
    sheetIds.add(selection.sheetId);
  }
  return (batch.format !== 'csv' || batch.sheets.length === 1) && !!batch.summary
    && fieldsOnly(batch.summary, ['createdCompoundIds', 'createdInventoryItemIds', 'linkedCompoundIds', 'skippedRowCount'])
    && values(batch.summary.createdCompoundIds)
    && values(batch.summary.createdInventoryItemIds) && values(batch.summary.linkedCompoundIds) && natural(batch.summary.skippedRowCount)
    && (batch.commit === undefined || validCommitRecord(batch, batch.commit));
}

function validCommitRecord(batch: ImportBatch, record: ImportCommitRecord): boolean {
  if (!fieldsOnly(record, ['sessionId', 'inventoryRevisionBefore', 'inventoryRevisionAfter', 'originCount', 'rows', 'issues'])
    || !id(record.sessionId) || !natural(record.inventoryRevisionBefore) || !natural(record.inventoryRevisionAfter)
    || record.inventoryRevisionAfter !== record.inventoryRevisionBefore + 1 || !positive(record.originCount)
    || !Array.isArray(record.rows) || !Array.isArray(record.issues)) return false;
  const sheets = new Map(batch.sheets.map(sheet => [sheet.selection.sheetId, sheet]));
  const coords = new Set<string>(), items = new Set<string>(), compounds = new Set<string>(), linked = new Set<string>();
  let skipped = 0;
  for (const row of record.rows as ImportCommitRecord['rows']) {
    const selected = sheets.get(row?.sheetId)?.selection;
    if (!selected || !positive(row.rowNumber) || row.rowNumber < selected.firstDataRow
      || (selected.lastDataRow !== null && row.rowNumber > selected.lastDataRow)) return false;
    const coord = JSON.stringify([row.sheetId, row.rowNumber]);
    if (coords.has(coord)) return false;
    coords.add(coord);
    if (row.action === 'skip') {
      if (!fieldsOnly(row, ['sheetId', 'rowNumber', 'action'])) return false;
      skipped++;
    } else {
      if (row.action !== 'create-item'
        || !fieldsOnly(row, ['sheetId', 'rowNumber', 'action', 'inventoryItemId', 'compoundId', 'compoundAction',
          'acknowledgedIssueCodes', 'independentBottleReason'])
        || !id(row.inventoryItemId) || items.has(row.inventoryItemId) || !values(row.acknowledgedIssueCodes)
        || (row.independentBottleReason !== null && !id(row.independentBottleReason))) return false;
      items.add(row.inventoryItemId);
      if (row.compoundAction === 'leave-unlinked') {
        if (row.compoundId !== null) return false;
      } else {
        if (!id(row.compoundId)) return false;
        if (row.compoundAction === 'create-compound' && !compounds.has(row.compoundId)) compounds.add(row.compoundId);
        else if (row.compoundAction === 'link-existing') linked.add(row.compoundId);
        else return false;
      }
    }
  }
  const { summary } = batch;
  if (items.size === 0 || items.size !== summary.createdInventoryItemIds.length || compounds.size !== summary.createdCompoundIds.length
    || linked.size !== summary.linkedCompoundIds.length || skipped !== summary.skippedRowCount
    || record.originCount < items.size + compounds.size
    || !summary.createdInventoryItemIds.every(key => items.has(key)) || !summary.createdCompoundIds.every(key => compounds.has(key))
    || !summary.linkedCompoundIds.every(key => linked.has(key) && !compounds.has(key))) return false;
  return (record.issues as ImportCommitRecord['issues']).every(issue => {
    if (!fieldsOnly(issue, ['code', 'severity', 'message', 'source', 'columnIndex', 'fieldPath'])
      || !id(issue.code) || !id(issue.message) || !['info', 'warning', 'review', 'error'].includes(issue.severity)
      || !nullableText(issue.fieldPath) || (issue.columnIndex !== null && !positive(issue.columnIndex))) return false;
    const source = issue.source;
    if (!fieldsOnly(source, ['fileName', 'sheetId', 'sheetName', 'rowNumber']) || source.fileName !== batch.fileName) return false;
    if (source.sheetId === null) return source.sheetName === null && source.rowNumber === null;
    return sheets.get(source.sheetId)?.sheetName === source.sheetName
      && (source.rowNumber === null || coords.has(JSON.stringify([source.sheetId, source.rowNumber])));
  });
}

export function commitOriginsMatch(batch: ImportBatch, origins: readonly ImportRowOrigin[]): boolean {
  const commit = batch.commit;
  if (!commit) return true;
  if (commit.originCount !== origins.length) return false;
  const coordinate = (entityType: ImportEntity, entityId: string, sheetId: string, rowNumber: number) =>
    JSON.stringify([entityType, entityId, sheetId, rowNumber]);
  const sources = new Set(origins.map(origin => coordinate(origin.entityType, origin.entityId, origin.sheetId, origin.rowNumber)));
  return commit.rows.every(row => row.action === 'skip'
    || (sources.has(coordinate('inventory-item', row.inventoryItemId, row.sheetId, row.rowNumber))
      && (row.compoundAction !== 'create-compound' || row.compoundId !== null
        && sources.has(coordinate('compound', row.compoundId, row.sheetId, row.rowNumber)))));
}

export function validImportOrigin(origin: ImportRowOrigin, batch: ImportBatch): boolean {
  if (!origin || !fieldsOnly(origin, ['batchId', 'sheetId', 'sheetName', 'rowNumber', 'sourceId', 'entityType', 'entityId', 'fields'])
    || origin.batchId !== batch.batchId || !id(origin.sheetId) || !id(origin.sourceId) || !id(origin.entityId)
    || !['compound', 'inventory-item', 'density-reference', 'bottle-density'].includes(origin.entityType)
    || !positive(origin.rowNumber) || !Array.isArray(origin.fields) || !origin.fields.length || origin.fields.length > importFields.length) return false;
  const sheet = batch.sheets.find(sheet => sheet.selection.sheetId === origin.sheetId);
  if (!sheet || sheet.sheetName !== origin.sheetName || origin.rowNumber < sheet.selection.firstDataRow
    || (sheet.selection.lastDataRow !== null && origin.rowNumber > sheet.selection.lastDataRow)) return false;
  const seen = new Set<ImportField>();
  for (const field of origin.fields as readonly ImportOriginField[]) {
    if (!field || !fieldsOnly(field, ['target', 'columnIndex', 'raw', 'sourceValueText', 'displayText', 'formulaExpression', 'value', 'unit', 'decision', 'reason'])
      || !sheet.mapping.columns.some(column => column.target === field.target && column.columnIndex === field.columnIndex)
      || seen.has(field.target) || !(nullableText(field.raw) || typeof field.raw === 'boolean' || Number.isFinite(field.raw))
      || !(nullableText(field.value) || Number.isFinite(field.value)) || !nullableText(field.unit)
      || !nullableText(field.sourceValueText) || !nullableText(field.displayText)
      || (field.formulaExpression !== undefined && !nullableText(field.formulaExpression))
      || (field.decision === 'accepted' ? field.reason !== null : field.decision !== 'discarded' || !id(field.reason))) return false;
    seen.add(field.target);
  }
  return true;
}
