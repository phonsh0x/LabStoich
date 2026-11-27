import type { CompoundId, DataSourceKind } from '../chemistry/types';
import type { InventoryDataField, InventoryItem, InventoryItemValidationResult, InventoryItemsValidationResult, InventoryValidationError } from './types';

const fields: readonly InventoryDataField[] = ['inventoryItemId', 'compoundId', 'laboratoryId', 'originalImportName', 'location', 'brand', 'supplier', 'specification', 'batchNumber', 'bottleNumber', 'purity', 'notes'];
const own = (o: Record<string, unknown>, k: string): unknown => Object.hasOwn(o, k) ? o[k] : undefined;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** knownCompoundIds必须来自已验证Compound；只读校验，不生成/合并/保存库存。 */
export function validateInventoryItem(input: unknown, knownCompoundIds: ReadonlySet<CompoundId>): InventoryItemValidationResult {
  const root = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  const iid = own(root, 'inventoryItemId'), cid = own(root, 'compoundId');
  const inventoryItemId = text(iid) ? iid : null, compoundId = text(cid) ? cid : null;
  const errors: InventoryValidationError[] = [];
  const add = (code: InventoryValidationError['code'], path: string): void => { errors.push({ code, path, compoundId, inventoryItemId }); };
  function object(v: unknown, keys: readonly string[], path: string): Record<string, unknown> | null {
    if (v == null) { add('required', path); return null; }
    if (typeof v !== 'object' || Array.isArray(v)) { add('invalid-type', path); return null; }
    const o = v as Record<string, unknown>;
    for (const k of Object.getOwnPropertyNames(o).sort()) if (!keys.includes(k)) add('unexpected-field', `${path}.${k}`);
    for (const k of keys) if (k in o && !Object.hasOwn(o, k)) add('required', `${path}.${k}`);
    return o;
  }
  function string(v: unknown, path: string, nullable = false): void {
    if (v === null && nullable) return;
    if (v == null) add('required', path);
    else if (typeof v !== 'string') add('invalid-type', path);
    else if (!text(v)) add('invalid-value', path);
  }
  function enumeration(v: unknown, allowed: readonly string[], path: string): void {
    if (v == null) add('required', path);
    else if (typeof v !== 'string') add('invalid-type', path);
    else if (!allowed.includes(v)) add('invalid-value', path);
  }
  function list(v: unknown, path: string, item: (v: unknown, path: string) => void): void {
    if (v == null) { add('required', path); return; }
    if (!Array.isArray(v)) { add('invalid-type', path); return; }
    if (!v.length) add('required', path);
    for (let i = 0; i < v.length; i++) item(Object.hasOwn(v, i) ? v[i] : undefined, `${path}[${i}]`);
  }
  const o = object(input, [...fields, 'verificationStatus', 'dataSources', 'archived'], 'inventoryItem');
  if (o) {
    if (Object.hasOwn(o, 'archived') && o.archived !== true) add('invalid-value', 'inventoryItem.archived');
    string(own(o, 'inventoryItemId'), 'inventoryItem.inventoryItemId');
    const c = own(o, 'compoundId'); string(c, 'inventoryItem.compoundId', true);
    if (text(c) && !knownCompoundIds.has(c)) add('invalid-reference', 'inventoryItem.compoundId');
    string(own(o, 'laboratoryId'), 'inventoryItem.laboratoryId', true);
    for (const k of ['originalImportName', 'brand', 'supplier', 'specification', 'batchNumber', 'bottleNumber', 'notes']) if (Object.hasOwn(o, k)) string(o[k], `inventoryItem.${k}`, true);
    if (Object.hasOwn(o, 'location') && o.location !== null) {
      const loc = object(o.location, ['rawText', 'room', 'storage'], 'inventoryItem.location');
      if (loc) for (const k of ['rawText', 'room', 'storage']) string(own(loc, k), `inventoryItem.location.${k}`, true);
    }
    if (Object.hasOwn(o, 'purity') && o.purity !== null) {
      const p = object(o.purity, typeof o.purity === 'object' && o.purity !== null && own(o.purity as Record<string, unknown>, 'kind') === 'other' ? ['kind', 'description'] : ['kind', 'value', 'unit', 'method'], 'inventoryItem.purity');
      if (p) {
        const kind = own(p, 'kind'); enumeration(kind, ['mass-percent', 'hplc-area-percent', 'assay-percent', 'other'], 'inventoryItem.purity.kind');
        if (kind === 'other') string(own(p, 'description'), 'inventoryItem.purity.description');
        else {
          const v = own(p, 'value');
          if (v !== null) {
            if (v === undefined) add('required', 'inventoryItem.purity.value');
            else if (typeof v !== 'number') add('invalid-type', 'inventoryItem.purity.value');
            else if (!Number.isFinite(v)) add('not-finite', 'inventoryItem.purity.value');
            else if (v < 0 || v > 100) add('out-of-range', 'inventoryItem.purity.value');
          }
          const unit = own(p, 'unit');
          if (unit == null) add('required', 'inventoryItem.purity.unit');
          else if (unit !== 'percent') add('invalid-unit', 'inventoryItem.purity.unit');
          string(own(p, 'method'), 'inventoryItem.purity.method', true);
        }
      }
    }
    enumeration(own(o, 'verificationStatus'), ['external-verified', 'user-input', 'unverified', 'conflict'], 'inventoryItem.verificationStatus');
    const ids = new Set<string>();
    list(own(o, 'dataSources'), 'inventoryItem.dataSources', (v, path) => {
      const s = object(v, ['sourceId', 'kind', 'reference', 'fields', 'importOrigin'], path);
      if (!s) return;
      const id = own(s, 'sourceId'); string(id, `${path}.sourceId`);
      if (text(id)) { if (ids.has(id)) add('invalid-reference', `${path}.sourceId`); ids.add(id); }
      enumeration(own(s, 'kind'), ['external-reference', 'user-input', 'formula-calculation'], `${path}.kind`);
      string(own(s, 'reference'), `${path}.reference`);
      list(own(s, 'fields'), `${path}.fields`, (f, p) => enumeration(f, fields, p));
      if (Object.hasOwn(s, 'importOrigin')) {
        const origin = object(s.importOrigin, ['batchId', 'sheetName', 'rowNumber'], `${path}.importOrigin`);
        if (origin) {
          string(own(origin, 'batchId'), `${path}.importOrigin.batchId`);
          string(own(origin, 'sheetName'), `${path}.importOrigin.sheetName`, true);
          const row = own(origin, 'rowNumber');
          if (row !== null) {
            if (row == null) add('required', `${path}.importOrigin.rowNumber`);
            else if (typeof row !== 'number') add('invalid-type', `${path}.importOrigin.rowNumber`);
            else if (!Number.isFinite(row)) add('not-finite', `${path}.importOrigin.rowNumber`);
            else if (!Number.isSafeInteger(row) || row < 1) add('out-of-range', `${path}.importOrigin.rowNumber`);
          }
        }
      }
    });
  }
  if (!errors.length) {
    const item = input as InventoryItem;
    const filled = fields.filter(f => f === 'location' ? item.location != null && Object.values(item.location).some(v => v !== null) : item[f] != null);
    const covers = (f: InventoryDataField, kind?: DataSourceKind): boolean => item.dataSources.some(s => (!kind || s.kind === kind) && s.fields.includes(f));
    for (const f of filled) if (!covers(f)) add('invalid-reference', `inventoryItem.${f}`);
    if (item.verificationStatus === 'external-verified') {
      for (const f of filled) if (!covers(f, 'external-reference')) add('inconsistent-verification', `inventoryItem.${f}`);
    } else if (item.verificationStatus === 'user-input' && !item.dataSources.some(s => s.kind === 'user-input')) add('inconsistent-verification', 'inventoryItem.verificationStatus');
  }
  const [first, ...rest] = errors;
  return first ? { status: 'error', errors: [first, ...rest] } : { status: 'success', item: input as InventoryItem };
}

/** 校验显式批次快照的全局库存ID唯一性；不与数据库合并，不修改输入数组或外键集合。 */
export function validateInventoryItems(input: unknown, knownCompoundIds: ReadonlySet<CompoundId>): InventoryItemsValidationResult {
  if (!Array.isArray(input)) return { status: 'error', errors: [{ code: input == null ? 'required' : 'invalid-type', path: 'items', compoundId: null, inventoryItemId: null }] };
  const errors: InventoryValidationError[] = [], ids = new Set<string>();
  for (let i = 0; i < input.length; i++) {
    const value: unknown = Object.hasOwn(input, i) ? input[i] : undefined;
    const result = validateInventoryItem(value, knownCompoundIds);
    if (result.status === 'error') errors.push(...result.errors.map(e => ({ ...e, path: e.path.replace(/^inventoryItem/, `items[${i}]`) })));
    if (typeof value === 'object' && value !== null) {
      const id = own(value as Record<string, unknown>, 'inventoryItemId'), cid = own(value as Record<string, unknown>, 'compoundId');
      if (text(id)) {
        if (ids.has(id)) errors.push({ code: 'duplicate-inventory-item-id', path: `items[${i}].inventoryItemId`, inventoryItemId: id, compoundId: text(cid) ? cid : null });
        ids.add(id);
      }
    }
  }
  const [first, ...rest] = errors;
  return first ? { status: 'error', errors: [first, ...rest] } : { status: 'success', items: input as InventoryItem[] };
}
