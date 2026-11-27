import { importLimits } from './limits';
import type { SheetSelection } from './preview-types';
import type { ParsedSheet, ParsedWorkbook } from './types';

const forbiddenKeys = new Set(['__proto__', 'prototype', 'constructor']);
const rawTypeByKind = { text: 'string', number: 'number', boolean: 'boolean', error: 'string' } as const;
const cellValue = (value: unknown) => value === null || ['string', 'number', 'boolean'].includes(typeof value);
const textOrNull = (value: unknown) => value === null || typeof value === 'string';

export const integerInRange = (value: unknown, max: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= max;
export const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const metadataText = (value: unknown): value is string => nonempty(value) && value.length <= 512;

// 只接受 Worker/业务契约使用的纯数据，不触发属性 getter，不递归处理深层对象。
export function hasSafeData(input: unknown): boolean {
  const ancestors = new WeakSet<object>();
  let remaining = importLimits.cells * 22;
  let textBudget = importLimits.outputText * 2;
  function check(value: unknown, depth: number): boolean {
    if (--remaining < 0 || depth > 20) return false;
    if (typeof value === 'string') {
      textBudget -= value.length;
      return value.length <= importLimits.cellText && textBudget >= 0;
    }
    if (value === null || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    if (typeof value !== 'object' || ancestors.has(value)) return false;
    const isArray = Array.isArray(value);
    const proto = Object.getPrototypeOf(value);
    if (isArray ? proto !== Array.prototype || value.length > importLimits.cells
      : proto !== Object.prototype && proto !== null) return false;
    const keys = Reflect.ownKeys(value);
    if (isArray ? keys.length !== value.length + 1 : keys.length > 48) return false;
    ancestors.add(value);
    for (const key of keys) {
      if (isArray && key === 'length') continue;
      if (typeof key !== 'string' || forbiddenKeys.has(key)
        || (isArray && (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length))) return false;
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !descriptor.enumerable || !('value' in descriptor) || !check(descriptor.value, depth + 1)) return false;
    }
    ancestors.delete(value);
    return true;
  }
  return check(input, 0);
}

export function validParsedWorkbook(workbook: ParsedWorkbook): boolean {
  if (!workbook || !metadataText(workbook.sessionId) || !metadataText(workbook.fileName) || /[\\/]/.test(workbook.fileName)
    || typeof workbook.fileDigest !== 'string' || !/^[a-f0-9]{64}$/i.test(workbook.fileDigest)
    || !integerInRange(workbook.byteLength, importLimits.fileBytes)
    || !['csv', 'xlsx'].includes(workbook.format) || !Array.isArray(workbook.sheets)
    || workbook.sheets.length === 0 || workbook.sheets.length > importLimits.sheets) return false;
  let cells = 0, rows = 0;
  const ids = new Set<string>();
  for (const sheet of workbook.sheets) {
    if (!sheet || !metadataText(sheet.sheetId) || ids.has(sheet.sheetId)
      || (sheet.sheetName !== null && !metadataText(sheet.sheetName))
      || !['visible', 'hidden', 'very-hidden'].includes(sheet.visibility)
      || !Array.isArray(sheet.rows) || sheet.rowCount !== sheet.rows.length) return false;
    ids.add(sheet.sheetId);
    let previousRow = 0;
    const seenRows = new Set<number>();
    for (const row of sheet.rows) {
      // XLSX 稀疏行号不等同于解析的行条数。CSV 嵌入换行也会稀疏。
      if (!row || !integerInRange(row.rowNumber, 1_048_576) || row.rowNumber <= previousRow
        || ++rows > importLimits.rows || !Array.isArray(row.cells)) return false;
      previousRow = row.rowNumber;
      seenRows.add(row.rowNumber);
      const columns = new Set<number>();
      for (const cell of row.cells) {
        if (!cell || !integerInRange(cell.columnIndex, importLimits.columns) || columns.has(cell.columnIndex)
          || ++cells > importLimits.cells || ![cell.sourceType, cell.sourceValueText, cell.displayText, cell.numberFormat].every(textOrNull)) return false;
        if (cell.kind === 'formula') {
          if (cell.raw !== null || !cell.formula || !textOrNull(cell.formula.expression) || !textOrNull(cell.formula.range)
            || !cellValue(cell.formula.cachedValue)) return false;
        } else {
          const type = Object.hasOwn(rawTypeByKind, cell.kind)
            ? rawTypeByKind[cell.kind as keyof typeof rawTypeByKind] : null;
          const blankValue = cell.raw === null || (workbook.format === 'csv' && cell.raw === '');
          if (cell.formula !== null || (cell.kind === 'blank' ? !blankValue
            : type === null || (typeof cell.raw !== type && !(cell.kind === 'error' && cell.raw === null)))) return false;
        }
        columns.add(cell.columnIndex);
      }
    }
    if (!Array.isArray(sheet.headerCandidates) || !sheet.headerCandidates.every((position: number) => seenRows.has(position))) return false;
  }
  return true;
}

export function validSelection(selection: SheetSelection, workbook: ParsedWorkbook, sheet: ParsedSheet): boolean {
  const maxRow = Math.max(sheet.rows.at(-1)?.rowNumber ?? 0, 1);
  if (selection.sessionId !== workbook.sessionId || !integerInRange(selection.firstDataRow, 1_048_576)
    || (selection.lastDataRow !== null && (!integerInRange(selection.lastDataRow, 1_048_576)
      || selection.lastDataRow < selection.firstDataRow))
    || (selection.laboratoryId !== null && !metadataText(selection.laboratoryId))) return false;
  if (selection.confirmedLocation !== null) {
    const location = selection.confirmedLocation;
    if (!location || Object.keys(location).length !== 3
      || ![location.rawText, location.room, location.storage].every(value => value === null || nonempty(value))
      || Object.values(location).every(value => value === null)) return false;
  }
  if (selection.additionalHeaderRows !== undefined && (!Array.isArray(selection.additionalHeaderRows)
    || selection.additionalHeaderRows.length > 16)) return false;
  const additional = selection.additionalHeaderRows ?? [];
  if (selection.headerRow === null) return additional.length === 0;
  const headers = [selection.headerRow, ...additional];
  return new Set(headers).size === headers.length && headers.every(position => integerInRange(position, maxRow)
    && position < selection.firstDataRow && sheet.rows.some(row => row.rowNumber === position));
}

/** JSON 物件键顺序独立，数组保留来源顺序。输入已通过上面的预算和纯数据检查。 */
export async function previewFingerprint(input: unknown): Promise<string> {
  const encoded = JSON.stringify(input, (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    const source = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(source).sort().map(key => [key, source[key]]));
  });
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(encoded)));
  return Array.from(digest, value => value.toString(16).padStart(2, '0')).join('');
}
