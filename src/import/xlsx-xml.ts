import { SaxesParser } from 'saxes';
import { importLimits as limits, ParseFailure } from './limits';

export interface CellSource {
  readonly originalType: string | null;
  readonly valueText: string | null;
  readonly formula: { readonly expression: string | null; readonly range: string | null } | null;
}
export interface SheetSource { readonly name: string; readonly relationshipId: string; readonly state: 'visible' | 'hidden' | 'very-hidden' }
export interface SourceIndex {
  readonly sheets: SheetSource[];
  readonly relationships: Map<string, string>;
  readonly cells: Map<string, Map<string, CellSource>>;
  elements: number;
  cellCount: number;
  xlsxContentType: boolean;
}
const invalidXml = () => new ParseFailure('invalid-xml', 'XLSX 含无效、不支持或不一致的 XML');
const limited = (code: string) => new ParseFailure(code, 'XLSX 的 XML 层级、行列或单元格资源超限');
function checkCellAddress(address: string): void {
  const match = /^([A-Z]{1,3})([1-9][0-9]{0,6})$/.exec(address);
  if (!match) throw invalidXml();
  if (Number(match[2]) > limits.rows) throw limited('row-limit');
  let column = 0;
  for (const letter of match[1]!) column = column * 26 + letter.charCodeAt(0) - 64;
  if (column > limits.columns) throw limited('column-limit');
}

export function inspectXml(path: string, bytes: Uint8Array, index: SourceIndex): void {
  const isWorkbook = path === 'xl/workbook.xml', isWorkbookRels = path === 'xl/_rels/workbook.xml.rels';
  let sheetCells: Map<string, CellSource> | null = null;
  let cell: { address: string; originalType: string | null; valueText: string | null; formula: CellSource['formula'] } | null = null;
  let field: 'v' | 'f' | null = null, content = '', depth = 0, fieldDepth = 0, lastRow = 0;
  const parser = new SaxesParser({ xmlns: true });
  parser.on('error', () => { throw invalidXml(); });
  parser.on('doctype', () => { throw new ParseFailure('xml-doctype', 'XLSX 不允许 DTD 或实体声明'); });
  parser.on('xmldecl', decl => {
    if (decl.encoding && !/^utf-8$/i.test(decl.encoding)) throw new ParseFailure('invalid-xml-encoding', 'XLSX XML 须为 UTF-8');
  });
  parser.on('opentag', tag => {
    if (++depth > limits.xmlDepth || ++index.elements > limits.xmlElements) throw limited('xml-limit');
    const attr = (name: string) => tag.attributes[name]?.value;
    if (depth === 1 && tag.local === 'worksheet') {
      sheetCells = new Map();
      index.cells.set(path, sheetCells);
    }
    if (path === '[Content_Types].xml' && tag.local === 'Override') {
      const type = attr('ContentType');
      if (attr('PartName') === '/xl/workbook.xml' && type === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml') index.xlsxContentType = true;
      if (type && /macroenabled|vbaproject/i.test(type)) throw new ParseFailure('macros-unsupported', '不支持启用宏的工作簿');
    }
    if (isWorkbook && tag.local === 'sheet') {
      const name = attr('name'), id = Object.values(tag.attributes).find(a => a.local === 'id' && a.uri.endsWith('/relationships'))?.value;
      const visibility = attr('state') ?? 'visible';
      if (!name || !id || name.length > 31 || ['__proto__', 'prototype', 'constructor'].includes(name.toLowerCase()) ||
          !['visible', 'hidden', 'veryHidden'].includes(visibility)) throw invalidXml();
      if (index.sheets.length >= limits.sheets) throw limited('sheet-limit');
      index.sheets.push({ name, relationshipId: id, state: visibility === 'hidden' ? 'hidden' : visibility === 'veryHidden' ? 'very-hidden' : 'visible' });
    }
    if (isWorkbookRels && tag.local === 'Relationship' && attr('Type')?.endsWith('/worksheet')) {
      const id = attr('Id'), target = attr('Target');
      if (!id || !target || attr('TargetMode') === 'External' || index.relationships.has(id)) throw invalidXml();
      const normalized = target.startsWith('/') ? target.slice(1) : 'xl/' + target;
      if (!/^xl\/(?:[A-Za-z0-9_.-]+\/)*[A-Za-z0-9_.-]+\.xml$/.test(normalized) || normalized.split('/').some(part => part === '.' || part === '..')) throw invalidXml();
      index.relationships.set(id, normalized);
    }
    if (!sheetCells) return;
    if (tag.local === 'dimension' || tag.local === 'mergeCell') {
      const ref = attr('ref');
      if (!ref) throw invalidXml();
      for (const address of ref.split(':')) checkCellAddress(address);
    } else if (tag.local === 'row') {
      const row = attr('r');
      lastRow = row === undefined ? lastRow + 1 : Number(row);
      if (!Number.isInteger(lastRow) || lastRow < 1) throw invalidXml();
      if (lastRow > limits.rows) throw limited('row-limit');
    } else if (tag.local === 'c') {
      const address = attr('r');
      if (!address || cell || sheetCells.has(address)) throw invalidXml();
      checkCellAddress(address);
      if (++index.cellCount > limits.cells) throw limited('cell-limit');
      cell = { address, originalType: attr('t') ?? null, valueText: null, formula: null };
    } else if (cell && (tag.local === 'v' || tag.local === 'f')) {
      if (field) throw invalidXml();
      field = tag.local;
      fieldDepth = depth;
      content = '';
      if (field === 'f') {
        const range = attr('ref') ?? null;
        if (range) for (const address of range.split(':')) checkCellAddress(address);
        cell.formula = { expression: null, range };
      }
    }
  });
  const text = (value: string) => {
    if (!field) return;
    if (content.length + value.length > limits.cellText) throw limited('cell-text-limit');
    content += value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', tag => {
    if (cell && field && depth === fieldDepth) {
      if (field === 'v') cell.valueText = content === '' ? null : content;
      else if (cell.formula) cell.formula = { ...cell.formula, expression: content || null };
      field = null;
    }
    if (cell && tag.local === 'c') {
      sheetCells!.set(cell.address, cell);
      cell = null;
    }
    depth--;
  });
  let xml: string;
  try { xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw invalidXml(); }
  // Saxes 不加载外部资源，DTD 被直接拒绝。
  parser.write(xml).close();
}
