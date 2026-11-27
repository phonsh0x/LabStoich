import { expect, test } from 'vitest';
import { archive, bottle } from '../storage/inventory-fixtures';
import { findBottleDuplicate, inventoryCsv, manualBottle, setBottleArchived } from '../../src/inventory/management';
import { validateInventoryArchive } from '../../src/storage/inventory-repository';

test('归档保留完整导入来源，且库存 CSV 省略归档记录', () => {
  const snapshot = archive();
  const item = snapshot.items[0]!;
  const archived = setBottleArchived(item, true);
  expect(archived.dataSources).toEqual(item.dataSources);
  expect(setBottleArchived(archived, false)).toEqual(item);
  const withArchive = { ...snapshot, items: [archived] };
  expect(() => validateInventoryArchive(withArchive)).not.toThrow();
  expect(inventoryCsv(withArchive).trim().split('\r\n')).toHaveLength(1);
});

test('瓶号拒绝自匹配、识别归档和全半角，区分已明确不同的库区', () => {
  const first = { ...bottle('first', null), bottleNumber: 'Ａ-01' };
  const second = { ...first, inventoryItemId: 'second', bottleNumber: 'a-01' };
  const snapshot = { inventoryRevision: 1, compounds: [], items: [setBottleArchived(first, true)] };
  expect(findBottleDuplicate(snapshot, first, null)).toBeUndefined();
  expect(findBottleDuplicate(snapshot, second, null)?.inventoryItemId).toBe('first');
  expect(findBottleDuplicate(snapshot, { ...second, laboratoryId: 'other-zone' }, null)).toBeUndefined();
});

test('手工编辑追加来源，并为可能被表格解释为公式的文本加保护', () => {
  const first = bottle('first', null);
  const changed = manualBottle('first', first, null, { notes: '=1+2', bottleNumber: '0007', location: null }, '', 'edit-1');
  expect(changed.dataSources[1]).toEqual(first.dataSources[0]);
  expect(changed.laboratoryId).toBe(first.laboratoryId);
  const csv = inventoryCsv({ inventoryRevision: 1, compounds: [], items: [changed] });
  expect(csv.startsWith('\uFEFF')).toBe(true);
  expect(csv).toContain('"0007"');
  expect(csv).toContain('"\'=1+2"');
});
