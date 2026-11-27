import { parseCsv } from './csv';
import { importLimits as limits, ParseFailure } from './limits';
import { headerCandidates, parseXlsx } from './xlsx';
import type { ParsedSheet, ParseIssue, ParseOptions, WorkbookParseResult } from './types';

export const baseName = (name: string) => name.split(/[\\/]/).at(-1) ?? '';

function rejected(fileName: string, code: string, message: string, rowNumber: number | null = null, columnIndex: number | null = null): WorkbookParseResult {
  return { status: 'rejected', issues: [{ code, message, severity: 'error', source: { fileName, sheetId: rowNumber === null ? null : 'sheet-1', sheetName: null, rowNumber }, columnIndex, fieldPath: null }] };
}

/** Worker 内的有界入口。独立测试可直接调用，浏览器调用方用 parseWorkbook。 */
export async function parseFileCore(file: File, options: ParseOptions = {}): Promise<WorkbookParseResult> {
  const fileName = baseName(file.name);
  try {
    if (!file.size) throw new ParseFailure('empty-file', '文件为空');
    if (file.size > limits.fileBytes) throw new ParseFailure('file-limit', '文件超过 20 MiB');
    const extension = /\.([^.]+)$/.exec(fileName)?.[1]?.toLowerCase();
    if (extension === 'xls') throw new ParseFailure('xls-unsupported', '旧 XLS 尚未支持，请用可信本地软件另存为 XLSX 或 CSV');
    if (extension !== 'xlsx' && extension !== 'csv') throw new ParseFailure('unsupported-format', '请选择 XLSX 或 CSV 文件');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const zip = bytes[0] === 0x50 && bytes[1] === 0x4b;
    const ole = bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0;
    if (zip !== (extension === 'xlsx') || ole) throw new ParseFailure('format-mismatch', '文件签名与扩展名不符，或文件已加密');
    const issues: ParseIssue[] = [];
    let suppressed = 0;
    const warn = (sheet: Pick<ParsedSheet, 'sheetId' | 'sheetName'>, code: string, message: string, row?: number, column?: number) => {
      if (issues.length >= limits.warnings) { suppressed++; return; }
      issues.push({ severity: 'warning', code, message, source: { fileName, ...sheet, rowNumber: row ?? null }, columnIndex: column ?? null, fieldPath: null });
    };
    const csvOptions = extension === 'csv'
      ? { encoding: options.csvEncoding ?? 'utf-8', delimiter: options.csvDelimiter ?? ',' } as const : null;
    let sheets: ParsedSheet[];
    if (csvOptions) {
      const sheet = { sheetId: 'sheet-1', sheetName: null } as const;
      const rows = parseCsv(bytes, csvOptions.encoding, csvOptions.delimiter, (code, message, row, column) => warn(sheet, code, message, row, column));
      sheets = [{ ...sheet, visibility: 'visible', rowCount: rows.length, headerCandidates: headerCandidates(rows), rows }];
    } else sheets = await parseXlsx(bytes, warn);
    if (suppressed) issues.push({ severity: 'warning', code: 'warnings-truncated', message: `还有 ${suppressed} 条警告，单元格数据仍完整`, source: { fileName, sheetId: null, sheetName: null, rowNumber: null }, columnIndex: null, fieldPath: null });
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    const fileDigest = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('');
    return { status: 'success', workbook: { sessionId: crypto.randomUUID(), fileName, fileDigest, format: extension, byteLength: bytes.length, csvOptions, sheets }, issues };
  } catch (error) {
    if (error instanceof ParseFailure) return rejected(fileName, error.code, error.message, error.rowNumber, error.columnIndex);
    return rejected(fileName, 'parse-failed', '文件内容损坏或解析环境不受支持');
  }
}
