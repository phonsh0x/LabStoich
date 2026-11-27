import { expect, expectTypeOf, test } from 'vitest';
import { validateInventoryItem, validateInventoryItems } from '../../src/inventory/validation';
import type { InventoryDataSource, InventoryItem, InventoryPurity } from '../../src/inventory/types';
import type { Compound, CompoundDataSource } from '../../src/chemistry/types';

// 虚构库存/实验室/来源，非真实库存。
const known: ReadonlySet<Compound['compoundId']> = new Set(['compound-a']);
const all = ['inventoryItemId', 'compoundId', 'laboratoryId', 'originalImportName', 'location', 'brand', 'supplier', 'specification', 'batchNumber', 'purity', 'notes'] as const;
function fixture(): InventoryItem {
  return { inventoryItemId: 'bottle-1', compoundId: 'compound-a', laboratoryId: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 'entry-1', kind: 'user-input', reference: '虚构手录条目1', fields: all }] };
}
function valid(input: unknown) {
  const r = validateInventoryItem(input, known); if (r.status !== 'success') throw new Error(JSON.stringify(r)); return r.item;
}
function errors(input: unknown) {
  const r = validateInventoryItem(input, known); if (r.status !== 'error') throw new Error('预期失败');
  expect(Object.keys(r)).toEqual(['status', 'errors']); return r.errors;
}
test('单条最小合法记录，可选字段缺失保持缺失', () => {
  const x = fixture(); expect(valid(x)).toBe(x);
  for (const k of ['purity', 'location', 'brand', 'originalImportName']) expect(Object.hasOwn(x, k)).toBe(false);
  expect(valid({ ...x, compoundId: null, laboratoryId: null, purity: null, location: null }).compoundId).toBeNull();
});
test('同化合物多库存、不同位置/实验室/批次均保留，不合并', () => {
  const items = ['a', 'b', 'c'].map((id, i) => ({ ...fixture(), inventoryItemId: `bottle-${id}`, laboratoryId: i ? 'lab-b' : 'lab-a', batchNumber: `lot-${i}`, originalImportName: '虚构导入名称', location: { rawText: `fixture shelf-${i}`, room: null, storage: null } }));
  const r = validateInventoryItems(items, known); expect(r.status).toBe('success');
  if (r.status === 'success') { expect(r.items).toBe(items); expect(r.items).toHaveLength(3); expect(new Set(r.items.map(x => x.batchNumber)).size).toBe(3); }
});
test.each([undefined, null, '', '   ', 1])('非法库存ID %j', inventoryItemId => { expect(errors({ ...fixture(), inventoryItemId })[0]?.inventoryItemId).toBeNull(); });
test('已填Compound外键必须存在，未知null不伪造关联', () => {
  for (const compoundId of [undefined, '', '  ', 1, 'unknown', 'COMPOUND-A']) expect(errors({ ...fixture(), compoundId })[0]?.path).toBe('inventoryItem.compoundId');
  expect(valid({ ...fixture(), compoundId: null }).compoundId).toBeNull();
});
test('重复ID跨实验室仍失败，错误定位后出现记录，不返回部分成功', () => {
  const r = validateInventoryItems([fixture(), { ...fixture(), laboratoryId: 'lab-other' }], known);
  expect(r.status).toBe('error');
  if (r.status === 'error') { expect(r.errors[0]).toMatchObject({ code: 'duplicate-inventory-item-id', path: 'items[1].inventoryItemId' }); expect(Object.keys(r)).toEqual(['status', 'errors']); }
});
test('空批次合法，稀疏/非数组批次拒绝；行内错误路径含下标', () => {
  expect(validateInventoryItems([], known).status).toBe('success');
  for (const input of [null, {}, new Array(1), [fixture(), { ...fixture(), compoundId: 'missing' }]]) {
    const r = validateInventoryItems(input, known); expect(r.status).toBe('error');
  }
  const r = validateInventoryItems([fixture(), { ...fixture(), compoundId: 'missing' }], known);
  if (r.status === 'error') expect(r.errors[0]?.path).toBe('items[1].compoundId');
});
test('未知纯度保留null或未知value，不补100%，HPLC/assay与质量分开', () => {
  expect(valid({ ...fixture(), purity: null }).purity).toBeNull();
  for (const kind of ['mass-percent', 'hplc-area-percent', 'assay-percent'] as const) {
    for (const value of [null, 0, 95, 100]) {
      const purity: InventoryPurity = { kind, value, unit: 'percent', method: null };
      expect(valid({ ...fixture(), purity }).purity).toBe(purity);
    }
  }
  valid({ ...fixture(), purity: { kind: 'other', description: 'fixture unknown assay basis: >95 label' } });
});
test.each([-1, 101, NaN, Infinity, -Infinity, '95', undefined])('非法纯度 %j', value => { expect(errors({ ...fixture(), purity: { kind: 'mass-percent', value, unit: 'percent', method: null } })[0]?.path).toBe('inventoryItem.purity.value'); });
test('纯度标签/单位/未知文本严格；不自动解析位置和规格', () => {
  for (const purity of [{ kind: 'HPLC', value: 95 }, { kind: 'mass-percent', value: 0.95, unit: 'fraction', method: null }, { kind: 'other', description: '' }]) errors({ ...fixture(), purity });
  const location = { rawText: 'fixture 未解析位置', room: null, storage: null };
  expect(valid({ ...fixture(), location, specification: 'fixture 原始规格文本' }).location).toBe(location);
  errors({ ...fixture(), location: { rawText: 'fixture' } });
});
test('来源/字段覆盖/核验：引用骨架复用，不能将计算声明当库存核实', () => {
  for (const dataSources of [[], null, undefined, [null], [fixture().dataSources[0], fixture().dataSources[0]], [{ ...fixture().dataSources[0], fields: ['cas'] }], [{ ...fixture().dataSources[0], fields: ['inventoryItemId'] }]]) errors({ ...fixture(), dataSources });
  for (const verificationStatus of ['unverified', 'conflict', 'user-input']) valid({ ...fixture(), verificationStatus });
  for (const verificationStatus of ['verified', 'formula-calculated', 'external-verified']) errors({ ...fixture(), verificationStatus });
  valid({ ...fixture(), verificationStatus: 'external-verified', dataSources: [{ ...fixture().dataSources[0], kind: 'external-reference' }] });
});
test('导入行定位只存储来源，不读文件；正安全整数行号', () => {
  const source = fixture().dataSources[0];
  valid({ ...fixture(), dataSources: [{ ...source, importOrigin: { batchId: 'fixture-batch', sheetName: null, rowNumber: null } }] });
  for (const rowNumber of [1, 30]) valid({ ...fixture(), dataSources: [{ ...source, importOrigin: { batchId: 'fixture-batch', sheetName: 'fixture-sheet', rowNumber } }] });
  for (const rowNumber of [0, -1, 1.5, NaN, Infinity, '2', Number.MAX_SAFE_INTEGER + 1]) errors({ ...fixture(), dataSources: [{ ...source, importOrigin: { batchId: 'fixture-batch', sheetName: null, rowNumber } }] });
});
test('拒绝未知/继承/未定义字段，不允许模式或密度被混入', () => {
  for (const input of [null, [], {}, Object.create(fixture()), { ...fixture(), brand: undefined }, { ...fixture(), laboratoryId: undefined }]) errors(input);
  for (const key of ['cas', 'dosingMode', 'densityOverride', 'actualTemperatureC']) expect(errors({ ...fixture(), [key]: 1 })[0]?.code).toBe('unexpected-field');
});
test('成功/失败/批量均不修改输入或有效Compound集合', () => {
  const item = fixture(); Object.freeze(item.dataSources[0].fields); Object.freeze(item.dataSources[0]); Object.freeze(item.dataSources); Object.freeze(item);
  const before = structuredClone(item), ids = [...known];
  expect(valid(item)).toBe(item); errors(Object.freeze({ ...item, compoundId: 'missing' }));
  const items = Object.freeze([item]); expect(validateInventoryItems(items, known).status).toBe('success');
  expect(item).toStrictEqual(before); expect([...known]).toEqual(ids);
  expectTypeOf<InventoryItem['compoundId']>().toEqualTypeOf<Compound['compoundId'] | null>();
  expectTypeOf<Pick<InventoryDataSource, 'sourceId' | 'kind' | 'reference'>>().toEqualTypeOf<Pick<CompoundDataSource, 'sourceId' | 'kind' | 'reference'>>();
});
