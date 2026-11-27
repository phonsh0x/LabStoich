import { expect, test, vi } from 'vitest';
import { createReactionLocator, recordedLocation, unconfirmedLocationSuggestions } from '../../src/search/reaction-locator';
import { batchPlan, bottle, compound } from '../storage/inventory-fixtures';

function fixture() {
  const identity = { ...compound('sample', '64-17-5'), preferredName: '合成试剂', nameEn: 'Synthetic Reagent', aliases: ['SR'] };
  const other = { ...compound('other', '67-64-1'), preferredName: '合成试剂' };
  const items = [bottle('b', identity.compoundId, '合成区2'), bottle('a', identity.compoundId, '合成区1'),
    bottle('different-cas', other.compoundId), { ...bottle('standalone', null), originalImportName: '独立记录' }];
  const getInventoryRevision = vi.fn(async () => 1);
  const getSnapshot = vi.fn(async () => ({ inventoryRevision: 1, compounds: [identity, other], items }));
  const getOriginsByEntity = vi.fn(async () => []);
  const getImportBatch = vi.fn(async () => undefined);
  return { getInventoryRevision, getSnapshot, getOriginsByEntity, getImportBatch };
}

test('规范化 CAS、名称、英文、别名、模糊和无 Compound，数字不参与身份匹配', async () => {
  const input = [
    { name: '合成试剂', cas: '６４ – １７ − ５' }, { name: '合成试剂', cas: '' }, { name: ' synthetic  reagent ', cas: '' },
    { name: 'ＳＲ', cas: '' }, { name: 'Synthet', cas: '' }, { name: '独立记录', cas: '' }, { name: '198', cas: '' },
  ].map((row, i) => ({ id: String(i), ...row }));
  const locator = createReactionLocator(fixture());
  const { rows } = await locator.find(input, new AbortController().signal);
  expect(rows.map(row => row.row.id)).toEqual(input.map(row => row.id));
  expect(rows.map(row => row.candidates[0]?.basis)).toEqual(['cas', 'name', 'name', 'alias', 'fuzzy', 'name', undefined]);
  expect(rows[0]?.candidates.map(candidate => candidate.item.inventoryItemId)).toEqual(['a', 'b']);
  expect(rows[0]?.conflicts).toBe(1);
  expect(rows[1]?.candidates).toHaveLength(3);
  expect(rows[5]?.candidates[0]?.compound).toBeUndefined();
});

test('冲突的 CAS 排除名称相近的瓶，相同修订复用快照，变化才重建', async () => {
  const inventory = fixture();
  const locator = createReactionLocator(inventory);
  const signal = new AbortController().signal;
  const pending = [{ id: 'row', name: 'Synthetic', cas: '7732-18-5' }];
  const result = await locator.find(pending, signal);
  expect(result.rows[0]).toMatchObject({ candidates: [], conflicts: 2 });
  await locator.find(pending, signal);
  expect(inventory.getSnapshot).toHaveBeenCalledTimes(1);
  inventory.getInventoryRevision.mockResolvedValue(2);
  inventory.getSnapshot.mockResolvedValue({ inventoryRevision: 2, items: [], compounds: [] });
  expect((await locator.find(pending, signal)).inventoryCount).toBe(0);
  expect(inventory.getSnapshot).toHaveBeenCalledTimes(2);
});

test('取消后丢弃快照读取，位置建议与记录的位置分开', async () => {
  const inventory = fixture();
  const controller = new AbortController();
  const pending = createReactionLocator(inventory).find([], controller.signal);
  controller.abort();
  await expect(pending).rejects.toHaveProperty('name', 'AbortError');
  expect(inventory.getSnapshot).not.toHaveBeenCalled();
  const item = batchPlan('locator', 0).addItems[0]!;
  expect(recordedLocation(item)).toBe('合成位置');
  expect(recordedLocation({ ...item, location: { rawText: '合成位置', room: '合成房间', storage: '合成位置' } })).toBe('合成位置 · 合成房间');
  expect(unconfirmedLocationSuggestions(item)).toEqual([]);
  expect(recordedLocation({ ...item, location: null })).toBeNull();
  expect(unconfirmedLocationSuggestions({ ...item, location: null })).toEqual(['合成表']);
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

test('旧快照晚于新快照返回时不能覆盖新修订缓存', async () => {
  const inventory = fixture();
  const old = deferred<Awaited<ReturnType<typeof inventory.getSnapshot>>>();
  inventory.getSnapshot.mockImplementationOnce(() => old.promise);
  const locator = createReactionLocator(inventory);
  const first = locator.find([], new AbortController().signal);
  await vi.waitFor(() => expect(inventory.getSnapshot).toHaveBeenCalledTimes(1));
  inventory.getInventoryRevision.mockResolvedValue(2);
  inventory.getSnapshot.mockResolvedValue({ inventoryRevision: 2, compounds: [], items: [] });
  expect((await locator.find([], new AbortController().signal)).revision).toBe(2);
  old.resolve({ inventoryRevision: 1, compounds: [], items: [bottle('old', null)] });
  expect((await first).revision).toBe(1);
  expect((await locator.find([], new AbortController().signal)).inventoryCount).toBe(0);
  expect(inventory.getSnapshot).toHaveBeenCalledTimes(2);
});

test('失效前启动的索引构建不能重新填充缓存', async () => {
  const inventory = fixture();
  const old = deferred<Awaited<ReturnType<typeof inventory.getSnapshot>>>();
  inventory.getSnapshot.mockImplementationOnce(() => old.promise);
  const locator = createReactionLocator(inventory);
  const first = locator.find([], new AbortController().signal);
  await vi.waitFor(() => expect(inventory.getSnapshot).toHaveBeenCalledTimes(1));
  locator.invalidate();
  old.resolve({ inventoryRevision: 1, compounds: [], items: [] });
  await first;
  await locator.find([], new AbortController().signal);
  expect(inventory.getSnapshot).toHaveBeenCalledTimes(2);
});
