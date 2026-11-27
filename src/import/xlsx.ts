import { CFB, read, utils } from 'xlsx';
import { importLimits as limits, outputTextBudget, ParseFailure } from './limits';
import type { CellValue, ParsedCell, ParsedRow, ParsedSheet } from './types';
import { inspectXml } from './xlsx-xml';
import type { SourceIndex } from './xlsx-xml';
import { readZip } from './zip';

type Warn = (sheet: Pick<ParsedSheet, 'sheetId' | 'sheetName'>, code: string, message: string, row?: number, column?: number) => void;
const invalidWorkbook = () => new ParseFailure('invalid-workbook', 'XLSX 工作簿、工作表或其关联无效');
const archiveApi = CFB as {
  readonly utils: { cfb_new(): object; cfb_add(archive: object, path: string, data: Uint8Array): void };
  write(archive: object, options: { type: 'array'; fileType: 'zip'; compression: false }): Uint8Array;
};
const fromCell = (value: unknown): CellValue => typeof value === 'number' ? (Number.isFinite(value) ? value : null)
  : typeof value === 'string' || typeof value === 'boolean' ? value : null;

/** 仅用可读取的文本行做排序稳定的候选。最终表头由映射阶段决定。 */
export function headerCandidates(rows: readonly ParsedRow[]): number[] {
  return rows.slice(0, 20).filter(row => row.cells.some(cell => cell.kind === 'text' && String(cell.raw).trim()))
    .slice(0, 8).map(row => row.rowNumber);
}

export async function parseXlsx(bytes: Uint8Array<ArrayBuffer>, warn: Warn): Promise<ParsedSheet[]> {
  const index: SourceIndex = { sheets: [], relationships: new Map(), cells: new Map(), elements: 0, cellCount: 0, xlsxContentType: false };
  const archive = archiveApi.utils.cfb_new();
  await readZip(bytes, (path, data) => {
    if (/vbaproject/i.test(path)) throw new ParseFailure('macros-unsupported', '不支持包含 VBA 项目的工作簿');
    if (!/\.(?:xml|rels)$/i.test(path)) return;
    if (!/^[\x20-\x7e]+$/.test(path)) throw invalidWorkbook();
    inspectXml(path, data, index);
    archiveApi.utils.cfb_add(archive, path, data);
  });
  if (!index.xlsxContentType || !index.sheets.length) throw new ParseFailure('format-mismatch', 'ZIP 内容不是受支持的 XLSX 工作簿');
  if (new Set(index.sheets.map(sheet => sheet.name.toUpperCase())).size !== index.sheets.length ||
      new Set(index.sheets.map(sheet => sheet.relationshipId)).size !== index.sheets.length) throw invalidWorkbook();
  for (const source of index.sheets) {
    const path = index.relationships.get(source.relationshipId);
    if (!path || !index.cells.has(path)) throw invalidWorkbook();
  }
  // 只读经过大小、CRC、XML 校验后重组的无压缩 OOXML。公式求值、宏、HTML 均不启用。
  const book = read(archiveApi.write(archive, { fileType: 'zip', type: 'array', compression: false }), {
    type: 'array', cellDates: false, cellNF: true, cellText: true, cellHTML: false,
    cellFormula: true, bookVBA: false, sheetStubs: true, xlfn: true,
  });
  if (book.SheetNames.length !== index.sheets.length) throw invalidWorkbook();
  const budget = outputTextBudget();
  return index.sheets.map((source, i) => {
    const coord = { sheetId: `sheet-${i + 1}`, sheetName: source.name };
    if (book.SheetNames[i] !== source.name || !Object.hasOwn(book.Sheets, source.name)) throw invalidWorkbook();
    const sheet = book.Sheets[source.name]!;
    const xmlCells = index.cells.get(index.relationships.get(source.relationshipId)!)!;
    const rowCells = new Map<number, ParsedCell[]>();
    let numericNoted = false;
    for (const [address, origin] of xmlCells) {
      const cell = sheet[address];
      const position = utils.decode_cell(address), row = position.r + 1, columnIndex = position.c + 1;
      const formula = origin.formula || cell?.f !== undefined || cell?.F !== undefined;
      const value = origin.originalType === 'e' ? origin.valueText : fromCell(cell?.v);
      const kind = formula ? 'formula' : origin.originalType === 'e' ? 'error'
        : typeof value === 'number' ? 'number' : typeof value === 'boolean' ? 'boolean'
          : typeof value === 'string' ? 'text' : 'blank';
      if (!cell && (origin.valueText !== null || origin.originalType === 'inlineStr') && !formula) throw invalidWorkbook();
      if (kind === 'number' && !numericNoted) {
        numericNoted = true;
        warn(coord, 'xlsx-numeric-identifier', '本表含数值单元格。若映射为标识符，请核对显示文本和源值，Excel 已丢失的输入无法还原', row, columnIndex);
      }
      if (kind === 'error') warn(coord, 'xlsx-error-cell', 'Excel 错误值保留供诊断', row, columnIndex);
      if (typeof cell?.v === 'number' && !Number.isFinite(cell.v)) warn(coord, 'xlsx-number-unrepresentable', '该数值不能用 JavaScript Number 表示，已保留底层文本', row, columnIndex);
      if (formula) warn(coord, 'xlsx-formula-cache', '公式未执行，缓存可能过期，仅供查看', row, columnIndex);
      const displayText = formula && origin.valueText === null ? null : fromCell(cell?.w ?? value)?.toString() ?? null;
      const numberFormat = typeof cell?.z === 'string' ? cell.z : null;
      const expression = origin.formula?.expression ?? cell?.f ?? null;
      const range = origin.formula?.range ?? cell?.F ?? null;
      for (const text of [value, displayText, numberFormat, expression, range]) {
        if (typeof text === 'string' && text.length > limits.cellText) throw new ParseFailure('cell-text-limit', `XLSX 单元格 ${address} 文本超限`);
      }
      budget([value, displayText, numberFormat, origin.valueText, expression, range]);
      const projected: ParsedCell = {
        columnIndex, kind, raw: formula ? null : value,
        sourceType: origin.originalType, sourceValueText: origin.valueText, displayText, numberFormat,
        formula: formula ? { expression, range, cachedValue: origin.valueText === null ? null : value } : null,
      };
      const cells = rowCells.get(row);
      if (cells) cells.push(projected);
      else rowCells.set(row, [projected]);
    }
    const rows = [...rowCells].sort((a, b) => a[0] - b[0]).map(([rowNumber, cells]) => ({
      rowNumber, cells: cells.sort((a, b) => a.columnIndex - b.columnIndex),
    }));
    if (!rows.some(row => row.cells.some(cell => cell.kind !== 'blank'))) warn(coord, 'empty-sheet', '工作表没有可读取的内容');
    return { ...coord, visibility: source.state, rowCount: rows.length, headerCandidates: headerCandidates(rows), rows };
  });
}
