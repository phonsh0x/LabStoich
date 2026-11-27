export type CsvEncoding = 'utf-8' | 'gbk' | 'gb18030';
export type CsvDelimiter = ',' | ';' | '\t';
export interface ParseOptions {
  readonly csvEncoding?: CsvEncoding;
  readonly csvDelimiter?: CsvDelimiter;
}

export type CellValue = string | number | boolean | null;
export interface ParsedCell {
  readonly columnIndex: number;
  readonly kind: 'blank' | 'text' | 'number' | 'boolean' | 'error' | 'formula';
  readonly raw: CellValue;
  /** XLSX 底层单元格类型及 <v> 文本，保留数值精度和公式缓存来源。 */
  readonly sourceType: string | null;
  readonly sourceValueText: string | null;
  readonly displayText: string | null;
  readonly numberFormat: string | null;
  readonly formula: { readonly expression: string | null; readonly range: string | null; readonly cachedValue: CellValue } | null;
}
export interface ParsedRow {
  readonly rowNumber: number;
  readonly cells: readonly ParsedCell[];
}
export interface ParsedSheet {
  readonly sheetId: string;
  readonly sheetName: string | null;
  readonly visibility: 'visible' | 'hidden' | 'very-hidden';
  readonly rowCount: number;
  readonly headerCandidates: readonly number[];
  readonly rows: readonly ParsedRow[];
}
export interface ImportSourceCoordinate {
  readonly fileName: string;
  readonly sheetId: string | null;
  readonly sheetName: string | null;
  readonly rowNumber: number | null;
}
export interface ParseIssue {
  readonly code: string;
  readonly severity: 'warning' | 'error';
  readonly message: string;
  readonly source: ImportSourceCoordinate;
  readonly columnIndex: number | null;
  readonly fieldPath: null;
}
export interface ParsedWorkbook {
  readonly sessionId: string;
  readonly fileName: string;
  readonly fileDigest: string;
  readonly format: 'xlsx' | 'csv';
  readonly byteLength: number;
  readonly csvOptions: { readonly encoding: CsvEncoding; readonly delimiter: CsvDelimiter } | null;
  readonly sheets: readonly ParsedSheet[];
}
export type WorkbookParseResult =
  | { readonly status: 'success'; readonly workbook: ParsedWorkbook; readonly issues: readonly ParseIssue[] }
  | { readonly status: 'rejected' | 'cancelled'; readonly issues: readonly ParseIssue[] };
