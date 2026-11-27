import { describe, expect, test } from 'vitest';
import { CFB, utils, write } from 'xlsx';
import { importLimits as limits } from '../../src/import/limits';
import { parseFileCore } from '../../src/import/parse-core';
import type { WorkbookParseResult } from '../../src/import/types';

function success(result: WorkbookParseResult) {
  expect(result.status, JSON.stringify(result.issues)).toBe('success');
  if (result.status !== 'success') throw new Error('预期成功');
  return result;
}
function failure(result: WorkbookParseResult, code: string) {
  expect(result.status).toBe('rejected');
  expect(result.issues[0]?.code).toBe(code);
}
const csv = (text: string) => new File([text], '合成.csv');
function workbook(multi = false): File {
  const book = utils.book_new();
  const one = utils.aoa_to_sheet([['虚构清单'], [], ['标识', '标识', '名称'], ['0007', '12345678901234567890', '虚构试剂甲'], ['1E+08', '001-02-3', 'Synthetic reagent']]);
  one['!merges'] = [utils.decode_range('A1:C1')];
  one.A6 = { t: 'n', v: 7, z: '0000' };
  one.B6 = { t: 'n', f: '1+2', v: 15 };
  one.C6 = { t: 'n', f: '9+1' };
  one['!ref'] = 'A1:C6';
  utils.book_append_sheet(book, one, '冷藏区');
  if (multi) {
    utils.book_append_sheet(book, utils.aoa_to_sheet([['名称', '瓶号'], ['Synthetic B', '007-B']]), '不同列序');
    utils.book_append_sheet(book, utils.aoa_to_sheet([]), '空表');
    utils.book_set_sheet_visibility(book, '不同列序', 1);
    utils.book_set_sheet_visibility(book, '空表', 2);
  }
  return new File([write(book, { type: 'array', bookType: 'xlsx', compression: true }) as ArrayBuffer], '虚构.xlsx');
}

const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
const sheetNs = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function zip(worksheet: string, compression = false, extra?: [string, string]): Uint8Array<ArrayBuffer> {
  const input = CFB.utils.cfb_new();
  const files: [string, string][] = [
    ['[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sample.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>'],
    ['_rels/.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relNs}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ['xl/workbook.xml', `<workbook xmlns="${sheetNs}" xmlns:r="${relNs}"><sheets><sheet name="合成" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${relNs}/worksheet" Target="worksheets/sample.xml"/></Relationships>`],
    ['xl/worksheets/sample.xml', worksheet],
  ];
  if (extra) files.push(extra);
  for (const [name, source] of files) CFB.utils.cfb_add(input, name, new TextEncoder().encode(declaration + source));
  return new Uint8Array(CFB.write(input, { type: 'array', fileType: 'zip', compression }) as Uint8Array);
}
const sheet = (xml: string) => `<worksheet xmlns="${sheetNs}">${xml}</worksheet>`;
const xlsx = (bytes: Uint8Array<ArrayBuffer>) => new File([bytes], '合成.xlsx');

describe('CSV', () => {
  test.each(['', '\uFEFF'])('UTF-8/BOM保留身份文本、换行和空字段', async bom => {
    const raw = bom + '名称,货号,CAS,备注\r\n虚构甲,0007,001-02-3,"引号""、逗号,\r\n下一行"\r\n\r\nSynthetic,12345678901234567890,1E+08,\r\n';
    const { workbook: book, issues } = success(await parseFileCore(csv(raw)));
    expect(book).toMatchObject({ format: 'csv', fileName: '合成.csv', csvOptions: { encoding: 'utf-8', delimiter: ',' } });
    expect(book.fileDigest).toMatch(/^[a-f\d]{64}$/);
    expect(book.sheets[0]).toMatchObject({ sheetName: null, rowCount: 3, headerCandidates: [1, 2, 5] });
    const rows = book.sheets[0]!.rows;
    expect(rows.map(row => row.rowNumber)).toEqual([1, 2, 5]);
    expect(rows[1]?.cells.map(cell => cell.raw)).toEqual(['虚构甲', '0007', '001-02-3', '引号"、逗号,\r\n下一行']);
    expect(rows[2]?.cells.map(cell => [cell.kind, cell.raw])).toEqual([['text', 'Synthetic'], ['text', '12345678901234567890'], ['text', '1E+08'], ['blank', '']]);
    expect(issues).toEqual([]);
  });
  test.each(['gbk', 'gb18030'] as const)('显式中文编码 %s', async encoding => {
    // “中文,0007” 的 GBK 字节，也是 GB18030 的子集。
    const file = new File([Uint8Array.of(0xd6, 0xd0, 0xce, 0xc4, 44, 48, 48, 48, 55)], '合成.csv');
    failure(await parseFileCore(file), 'invalid-encoding');
    const { workbook: book } = success(await parseFileCore(file, { csvEncoding: encoding }));
    expect(book.sheets[0]?.rows[0]?.cells.map(cell => cell.raw)).toEqual(['中文', '0007']);
  });
  test('GB18030 四字节、分隔符选项与列数警告', async () => {
    const file = new File([Uint8Array.of(0x95, 0x32, 0x82, 0x36, 59, 48, 10, 88)], '合成.csv');
    const result = success(await parseFileCore(file, { csvEncoding: 'gb18030', csvDelimiter: ';' }));
    expect(result.workbook.sheets[0]?.rows[0]?.cells.map(cell => cell.raw)).toEqual(['𠀀', '0']);
    expect(result.issues[0]).toMatchObject({ code: 'ragged-row', source: { sheetId: 'sheet-1', rowNumber: 2 } });
  });
  test('格式错误定位到逻辑记录起始物理行且不给部分工作簿', async () => {
    const result = await parseFileCore(csv('A,B\n"x\ny",z\n"未结束'));
    failure(result, 'invalid-csv');
    expect(result.issues[0]).toMatchObject({ columnIndex: 1, source: { rowNumber: 4 } });
    expect(result).not.toHaveProperty('workbook');
  });
  test('保留危险样式的源文本，不解释为公式或 HTML', async () => {
    const result = success(await parseFileCore(csv('A,B\n=2+2,<b>测试</b>\n"",-1')));
    expect(result.workbook.sheets[0]?.rows[1]?.cells.map(c => [c.kind, c.raw])).toEqual([['text', '=2+2'], ['text', '<b>测试</b>']]);
    expect(result.workbook.sheets[0]?.rows[2]?.cells[0]?.raw).toBe('');
  });
});

describe('XLSX', () => {
  test('单工作表保留列号、空行、合并标题、格式与公式缓存', async () => {
    const result = success(await parseFileCore(workbook()));
    const parsed = result.workbook.sheets[0]!;
    expect(parsed.rowCount).toBe(5);
    expect(parsed.rows.map(row => row.rowNumber)).toEqual([1, 3, 4, 5, 6]);
    expect(parsed.rows[0]?.cells.map(cell => cell.columnIndex)).toEqual([1]);
    expect(parsed.rows[1]?.cells.map(cell => cell.raw)).toEqual(['标识', '标识', '名称']);
    expect(parsed.rows[2]?.cells.map(cell => cell.raw)).toEqual(['0007', '12345678901234567890', '虚构试剂甲']);
    expect(parsed.rows[3]?.cells.map(cell => cell.raw)).toEqual(['1E+08', '001-02-3', 'Synthetic reagent']);
    expect(parsed.rows[4]?.cells[0]).toMatchObject({ kind: 'number', raw: 7, displayText: '0007', numberFormat: '0000', sourceValueText: '7' });
    expect(parsed.rows[4]?.cells[1]).toMatchObject({ kind: 'formula', raw: null, formula: { expression: '1+2', cachedValue: 15 } });
    expect(parsed.rows[4]?.cells[2]).toMatchObject({ kind: 'formula', raw: null, displayText: null, formula: { expression: '9+1', cachedValue: null } });
    expect(result.issues.map(issue => issue.code)).toEqual(['xlsx-numeric-identifier', 'xlsx-formula-cache', 'xlsx-formula-cache']);
  });
  test('各自列顺序、可见性与空工作表保持', async () => {
    const result = success(await parseFileCore(workbook(true)));
    const sheets = result.workbook.sheets;
    expect(sheets.map(s => [s.sheetName, s.visibility, s.rowCount])).toEqual([['冷藏区', 'visible', 5], ['不同列序', 'hidden', 2], ['空表', 'very-hidden', 0]]);
    expect(sheets[1]?.rows[1]?.cells.map(cell => cell.raw)).toEqual(['Synthetic B', '007-B']);
    expect(result.issues).toContainEqual(expect.objectContaining({ code: 'empty-sheet', source: expect.objectContaining({ sheetId: 'sheet-3' }) }));
  });
  test('独立合成 OOXML 保留超精度数值原文，禁止从二进制近似还原货号', async () => {
    const bytes = zip(sheet('<sheetData><row r="1"><c r="A1"><v>12345678901234567890</v></c></row></sheetData>'));
    const result = success(await parseFileCore(xlsx(bytes)));
    expect(result.workbook.sheets[0]?.rows[0]?.cells[0]).toMatchObject({ kind: 'number', sourceValueText: '12345678901234567890' });
  });
});

describe('拒绝边界', () => {
  test('文件为空、扩展名错误、XLS 及伪装', async () => {
    failure(await parseFileCore(csv('')), 'empty-file');
    failure(await parseFileCore(new File(['x'], 'sample.txt')), 'unsupported-format');
    failure(await parseFileCore(new File(['x'], 'sample.xls')), 'xls-unsupported');
    failure(await parseFileCore(new File(['A,B'], 'sample.xlsx')), 'format-mismatch');
    failure(await parseFileCore(new File([await workbook().arrayBuffer()], 'sample.csv')), 'format-mismatch');
    failure(await parseFileCore(csv('<html><table>fake</table></html>')), 'format-mismatch');
  });
  test('压缩包截断及存储项 CRC 损坏', async () => {
    const bytes = zip(sheet('<sheetData/>'));
    failure(await parseFileCore(xlsx(bytes.slice(0, -10))), 'invalid-zip');
    const index = new TextDecoder().decode(bytes).indexOf('<sheetData/>');
    expect(index).toBeGreaterThan(0);
    bytes[index + 1] = 'x'.charCodeAt(0);
    failure(await parseFileCore(xlsx(bytes)), 'invalid-zip');
  });
  test('实际解压超过声明长度及压缩比超限', async () => {
    const bytes = zip(sheet('<sheetData/>'), true);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const directory = view.getUint32(bytes.length - 6, true);
    const local = view.getUint32(directory + 42, true);
    expect(view.getUint16(directory + 10, true)).toBe(8);
    view.setUint32(directory + 24, 1, true); view.setUint32(local + 22, 1, true);
    failure(await parseFileCore(xlsx(bytes)), 'zip-limit');
    // 同一压缩段改为高膨胀率声明，必须先于分配输出缓冲区拒绝。
    view.setUint32(directory + 24, view.getUint32(directory + 20, true) * (limits.zipRatio + 1), true);
    failure(await parseFileCore(xlsx(bytes)), 'zip-limit');
  });
  test('累计文本限制防止重复共享长文本放大主线程结果', async () => {
    const book = utils.book_new();
    utils.book_append_sheet(book, utils.aoa_to_sheet(Array.from({ length: 300 }, () => ['x'.repeat(32_000)])), '共享文本');
    const file = new File([write(book, { type: 'array', bookType: 'xlsx', bookSST: true }) as ArrayBuffer], '合成.xlsx');
    failure(await parseFileCore(file), 'output-text-limit');
  });
  test('DTD、畸形 XML、过深 XML、宏阻断', async () => {
    failure(await parseFileCore(xlsx(zip('<!DOCTYPE worksheet>' + sheet('<sheetData/>')))), 'xml-doctype');
    failure(await parseFileCore(xlsx(zip(sheet('<sheetData>')))), 'invalid-xml');
    failure(await parseFileCore(xlsx(zip(sheet('<a>'.repeat(65) + '</a>'.repeat(65))))), 'xml-limit');
    failure(await parseFileCore(xlsx(zip(sheet('<sheetData/>'), false, ['xl/vbaProject.bin', 'synthetic']))), 'macros-unsupported');
  });
  test('文件大小、行列数与单元格文本限制', async () => {
    failure(await parseFileCore(new File([new Uint8Array(limits.fileBytes + 1)], '合成.csv')), 'file-limit');
    failure(await parseFileCore(csv('1\n'.repeat(limits.rows + 1))), 'row-limit');
    failure(await parseFileCore(csv(','.repeat(limits.columns))), 'column-limit');
    failure(await parseFileCore(csv('x'.repeat(limits.cellText + 1))), 'cell-text-limit');
    failure(await parseFileCore(xlsx(zip(sheet('<dimension ref="A1:A50001"/><sheetData/>')))), 'row-limit');
    failure(await parseFileCore(xlsx(zip(sheet('<dimension ref="A1:IW1"/><sheetData/>')))), 'column-limit');
  });
  test('工作表数和总单元格额度', async () => {
    const book = utils.book_new();
    for (let i = 0; i <= limits.sheets; i++) utils.book_append_sheet(book, utils.aoa_to_sheet([]), `测试${i}`);
    failure(await parseFileCore(new File([write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer], '合成.xlsx')), 'sheet-limit');
    failure(await parseFileCore(csv(('a,'.repeat(99) + 'a\n').repeat(5001))), 'cell-limit');
  });
});
