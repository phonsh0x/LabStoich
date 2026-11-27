import Papa from 'papaparse';
import { importLimits as limits, outputTextBudget, ParseFailure } from './limits';
import type { CsvDelimiter, CsvEncoding, ParsedCell, ParsedRow } from './types';

type Warn = (code: string, message: string, row?: number, column?: number) => void;

/** 先按引号边界识别记录与物理行号，再交给 Papa 解析每个有界记录。 */
export function parseCsv(bytes: Uint8Array<ArrayBuffer>, encoding: CsvEncoding, delimiter: CsvDelimiter, warn: Warn): ParsedRow[] {
  if (!['utf-8', 'gbk', 'gb18030'].includes(encoding) || ![',', ';', '\t'].includes(delimiter)) {
    throw new ParseFailure('invalid-csv-options', 'CSV 编码或分隔符选项不受支持');
  }
  let source: string;
  try {
    if (encoding !== 'utf-8' && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new Error();
    source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch { throw new ParseFailure('invalid-encoding', 'CSV 无法按所选编码解码，请检查 UTF-8、GBK 或 GB18030'); }
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(source) || /^\s*<(?:!doctype|\?xml|html(?:\s|>))/i.test(source)) {
    throw new ParseFailure('format-mismatch', 'CSV 内容不是受支持的文本表格');
  }
  if (source.includes('\uFFFD')) throw new ParseFailure('invalid-encoding', 'CSV 含替换字符，无法可靠保留原始文本');
  const rows: ParsedRow[] = [];
  const budget = outputTextBudget();
  let rowStart = 0, physicalLine = 1, rowNumber = 1, records = 0, total = 0;
  let columns = 1, fieldLength = 0, expectedColumns: number | null = null;
  let mode: 'start' | 'plain' | 'quoted' | 'closed' = 'start';
  const tooLong = () => new ParseFailure('cell-text-limit', `CSV 第 ${rowNumber} 行单元格文本超限`, rowNumber, columns);
  const malformed = () => new ParseFailure('invalid-csv', `CSV 第 ${rowNumber} 行引号格式无效`, rowNumber, columns);
  function finish(end: number): void {
    if (++records > limits.rows) throw new ParseFailure('row-limit', 'CSV 记录数超限');
    if (end === rowStart) return;
    const record = source.slice(rowStart, end);
    const result = Papa.parse<string[]>(record, { delimiter, newline: '\n', header: false, dynamicTyping: false, fastMode: false, skipEmptyLines: false });
    const fields = record === '\uFEFF' ? [''] : result.data[0];
    if (!fields || (record !== '\uFEFF' && result.data.length !== 1) || fields.length !== columns || result.errors.length) throw malformed();
    if (record.startsWith('\uFEFF')) fields[0] = '\uFEFF' + fields[0]; // 只允许解码器去除文件开头的 BOM。
    total += fields.length;
    if (total > limits.cells) throw new ParseFailure('cell-limit', 'CSV 单元格总量超限');
    budget(fields);
    budget(fields); // raw 与 displayText 都会跨 Worker 传输。
    if (expectedColumns === null) expectedColumns = fields.length;
    else if (fields.length !== expectedColumns) warn('ragged-row', `该行有 ${fields.length} 列，首条记录有 ${expectedColumns} 列，请核对映射`, rowNumber);
    const cells: ParsedCell[] = fields.map((value, index) => ({
      columnIndex: index + 1, kind: value === '' ? 'blank' : 'text', raw: value,
      sourceType: null, sourceValueText: null, displayText: value, numberFormat: null, formula: null,
    }));
    rows.push({ rowNumber, cells });
  }
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    const newline = ch === '\n' || ch === '\r';
    const crlf = ch === '\r' && source[i + 1] === '\n';
    if (mode === 'quoted') {
      if (ch === '"') {
        if (source[i + 1] === '"') { i++; fieldLength++; }
        else mode = 'closed';
      } else {
        fieldLength += crlf ? 2 : 1;
        if (newline) physicalLine++;
        if (crlf) i++;
      }
    } else if (newline) {
      finish(i);
      if (crlf) i++;
      rowStart = i + 1;
      rowNumber = ++physicalLine;
      columns = 1;
      fieldLength = 0;
      mode = 'start';
    } else if (ch === delimiter) {
      if (++columns > limits.columns) throw new ParseFailure('column-limit', `CSV 第 ${rowNumber} 行列数超限`, rowNumber, columns);
      fieldLength = 0;
      mode = 'start';
    } else if (mode === 'closed') {
      // 不吞掉结束引号后的空白或其他文本。由调用者修正不规范 CSV。
      throw malformed();
    } else if (ch === '"') {
      if (mode !== 'start') throw malformed();
      mode = 'quoted';
    } else {
      mode = 'plain';
      fieldLength++;
    }
    if (fieldLength > limits.cellText) throw tooLong();
  }
  if (mode === 'quoted') throw malformed();
  if (rowStart < source.length) finish(source.length);
  if (!rows.length) warn('empty-sheet', 'CSV 没有可读取的记录');
  return rows;
}
