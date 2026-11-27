import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/storage/database';
import { createInventoryRepository, validateInventoryArchive } from '../../src/storage/inventory-repository';
import { archive, batchPlan, compound, density } from './inventory-fixtures';

describe('库存仓储纯验证边界', () => {
  it('校验完整版本化归档，并保留未知值与原始来源', () => {
    const source = archive();
    const original = structuredClone(source);
    expect(() => validateInventoryArchive(source)).not.toThrow();
    expect(source).toEqual(original);
    expect(source.compounds[0]!.averageMolarMass).toBeNull();
    expect(source.origins[0]!.fields[0]!.raw).toBe(' 合成样品 ');
  });

  it('拒绝缺失外键、重复 ID、来源侧表缺失和摘要悬空', () => {
    const source = archive();
    for (const invalid of [
      { ...source, compounds: [] },
      { ...source, compounds: [...source.compounds, source.compounds[0]!] },
      { ...source, origins: source.origins.slice(0, 1) },
      { ...source, origins: source.origins.slice(1) },
      { ...source, origins: [...source.origins, source.origins[0]!] },
      { ...source, batches: [{ ...source.batches[0]!, summary: { ...source.batches[0]!.summary, linkedCompoundIds: ['missing'] } }] },
    ]) expect(() => validateInventoryArchive(invalid)).toThrow(expect.objectContaining({ code: 'invalid-record' }));
  });

  it('来源校验严格使用批次的源行范围和确认列', () => {
    const source = archive();
    const origin = source.origins[0]!;
    for (const change of [
      { ...origin, rowNumber: 9 },
      { ...origin, fields: [{ ...origin.fields[0]!, columnIndex: 3 }] },
      { ...origin, sourceId: 'not-an-entity-source' },
    ]) expect(() => validateInventoryArchive({ ...source, origins: [change, source.origins[1]!] })).toThrow();
  });

  it('密度关联须与库存瓶化合物一致，通用和瓶密度 ID 不重叠', () => {
    const source = archive();
    const cid = source.compounds[0]!.compoundId;
    const reference = density('density-1', cid);
    const binding = { inventoryItemId: source.items[0]!.inventoryItemId, referenceIds: [reference.id], bottleDensity: density('density-2', cid) };
    const full = { ...source, densityReferences: [reference], densityBindings: [binding] };
    expect(() => validateInventoryArchive(full)).not.toThrow();
    expect(() => validateInventoryArchive({ ...full, densityBindings: [{ ...binding, bottleDensity: reference }] })).toThrow();
    expect(() => validateInventoryArchive({ ...full, densityReferences: [density('density-1', 'unknown')] })).toThrow();
  });

  it('拒绝危险属性和无效数据版本', () => {
    const source = archive();
    expect(() => validateInventoryArchive({ ...source, schemaVersion: 2 as 1 })).toThrow();
    const contaminated = JSON.parse('{"__proto__":{"polluted":1}}') as object;
    expect(() => validateInventoryArchive(Object.assign(Object.create(null), source, contaminated))).toThrow();
  });

  it('未知和禁用的 IndexedDB 都返回可诊断的可用性错误', async () => {
    await expect(openDatabase(undefined)).rejects.toMatchObject({ code: 'unavailable' });
    const disabled = { open() { throw new DOMException('synthetic', 'SecurityError'); } } as unknown as IDBFactory;
    await expect(openDatabase(disabled)).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('空计划、重复 ID、来源坐标错误等在打开数据库前被拒绝', async () => {
    const repo = createInventoryRepository(undefined);
    const plan = batchPlan('unit', 0), item = compound('one');
    for (const invalid of [
      { expectedInventoryRevision: 0 }, { expectedInventoryRevision: -1, addCompounds: [item] },
      { expectedInventoryRevision: 0, addCompounds: [item, item] },
      { ...plan, addOrigins: [] },
      { ...plan, addOrigins: [{ ...plan.addOrigins[0]!, rowNumber: 1 }, plan.addOrigins[1]!] },
    ]) await expect(repo.writeInventory(invalid)).rejects.toMatchObject({ code: 'invalid-record' });
  });
});
