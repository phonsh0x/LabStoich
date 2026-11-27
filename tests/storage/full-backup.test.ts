import { expect, test } from 'vitest';
import { backupFilename, createBackup } from '../../src/storage/backup';
import { encodeFullBackup, MAX_FULL_BACKUP_BYTES, parseWorkbenchBackup, type FullBackupFile } from '../../src/storage/full-backup';
import { countBackupInventory } from '../../src/storage/full-backup-storage';
import { calculateWorkbench } from '../../src/ui/calculation';
import { emptyArchive, fullBackupFixture, populatedArchive } from './full-backup-fixtures';

const createdAt = '2026-11-20T01:02:03.000Z';
const source = async () => (await encodeFullBackup(fullBackupFixture(), createdAt)).json;
async function resign(file: FullBackupFile): Promise<string> {
  const { integrity: startingChecksum, ...payload } = file;
  expect(startingChecksum.algorithm).toBe('SHA-256');
  const bytes = new TextEncoder().encode(JSON.stringify(payload));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const digest = Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
  return JSON.stringify({ ...payload, integrity: { algorithm: 'SHA-256', digest } });
}

test('空库存和单独化合物的完整备份保留数据及版本', async () => {
  for (const inventory of [emptyArchive, { ...emptyArchive, compounds: [populatedArchive().compounds[0]!] }]) {
    const before = fullBackupFixture(inventory);
    const { json } = await encodeFullBackup(before, createdAt);
    const file = await parseWorkbenchBackup(json);
    expect(file).toMatchObject({ formatVersion: 2, kind: 'full', databaseVersion: 2, createdAt });
    expect(file.data).toStrictEqual(before);
  }
  expect(backupFilename(createdAt, true)).toBe('LabStoich-FullBackup-20261120-010203.json');
});

test('重复 CAS、独立瓶、位置、未关联库存、密度、来源和正式回执无损往返', async () => {
  const data = fullBackupFixture();
  const result = await parseWorkbenchBackup(await source());
  expect(result.data).toStrictEqual(data);
  expect(result.formatVersion).toBe(2);
  if (result.formatVersion !== 2) throw new Error('wrong fixture version');
  expect(countBackupInventory(result.data.inventory)).toEqual({ compounds: 2, inventoryItems: 4, densityReferences: 1,
    inventoryDensityBindings: 1, importBatches: 1, importOrigins: 2, receipts: 1 });
  expect(result.data.inventory.items.filter(item => item.compoundId === null)).toHaveLength(1);
  expect(result.data.inventory.origins[0]!.fields[0]).toMatchObject({ columnIndex: 2, raw: ' 合成样品 ', value: '合成样品' });
});

test('空纯度、非法输入、小数原文、零和计算假设往返', async () => {
  const data = fullBackupFixture();
  data.reaction.reagents[4]!.actualVolumeUL = -0;
  const { json } = await encodeFullBackup(data, createdAt);
  const { data: { reaction } } = await parseWorkbenchBackup(json);
  expect(reaction.reagents).toStrictEqual(data.reaction.reagents);
  expect(Object.is(reaction.reagents[4]!.actualVolumeUL, -0)).toBe(true);
  const calculate = (draft: typeof reaction) => calculateWorkbench(draft.reagents, draft.baselineReagentId);
  expect(calculate(reaction)).toStrictEqual(calculate(data.reaction));
  expect(json).not.toContain('purityAssumption');
});

test('按版本路由，v1 保留既有范围且不具有 v2 的库存字段', async () => {
  const { reaction, layout } = fullBackupFixture();
  const legacy = createBackup(reaction, layout, createdAt);
  expect(await parseWorkbenchBackup(JSON.stringify(legacy))).toStrictEqual(legacy);
  expect(legacy.data).not.toHaveProperty('inventory');
});

test('校验值能检测损坏，允许外层序列化空白调整', async () => {
  const json = await source();
  expect(await parseWorkbenchBackup(JSON.stringify(JSON.parse(json), null, 2))).toEqual(await parseWorkbenchBackup(json));
  await expect(parseWorkbenchBackup(json.replace('合成备份草稿', '损坏的草稿'))).rejects.toThrow('SHA-256');
  await expect(parseWorkbenchBackup(json.replace(/"digest":"./, '"digest":"!'))).rejects.toThrow('校验信息');
});

test.each(['', '{', '[]', '{}', 'null', '{"format":"LabStoich-Backup","formatVersion":8}'])('拒绝无效文件 %s', async json => {
  await expect(parseWorkbenchBackup(json)).rejects.toThrow();
});

test.each([
  ['重复主键', (file: FullBackupFile) => ({ ...file.data.inventory, items: [...file.data.inventory.items, file.data.inventory.items[0]!] })],
  ['缺失外键', (file: FullBackupFile) => ({ ...file.data.inventory, compounds: [] })],
  ['缺失密度参考', (file: FullBackupFile) => ({ ...file.data.inventory, densityReferences: [] })],
  ['缺失来源', (file: FullBackupFile) => ({ ...file.data.inventory, origins: [] })],
  ['重复来源', (file: FullBackupFile) => ({ ...file.data.inventory, origins: [...file.data.inventory.origins, file.data.inventory.origins[0]!] })],
  ['回执修订越界', (file: FullBackupFile) => ({ ...file.data.inventory, inventoryRevision: 0 })],
  ['无效库存修订', (file: FullBackupFile) => ({ ...file.data.inventory, inventoryRevision: -1 })],
  ['重复回执请求', (file: FullBackupFile) => ({ ...file.data.inventory, batches: [...file.data.inventory.batches, { ...file.data.inventory.batches[0]!, batchId: 'duplicate-request' }] })],
] as const)('带有效摘要仍拒绝%s', async (_label, mutate) => {
  const file = JSON.parse(await source()) as FullBackupFile;
  await expect(parseWorkbenchBackup(await resign({ ...file, data: { ...file.data, inventory: mutate(file) } }))).rejects.toThrow();
});

test('无效数据库版本、缺失字段及非法侧栏被拒绝', async () => {
  const file = JSON.parse(await source()) as FullBackupFile;
  await expect(parseWorkbenchBackup(JSON.stringify({ ...file, databaseVersion: 3 }))).rejects.toThrow('数据库版本');
  const { layout, ...noLayout } = file.data;
  expect(layout).toBeDefined();
  await expect(parseWorkbenchBackup(await resign({ ...file, data: noLayout as FullBackupFile['data'] }))).rejects.toThrow('字段');
  await expect(parseWorkbenchBackup(await resign({ ...file, data: { ...file.data, preferences: { searchCollapsed: 'yes' as unknown as boolean } } }))).rejects.toThrow('侧栏');
});

test('限制恶意 JSON 的深度、体积、字符串和污染属性', async () => {
  const json = await source();
  await expect(parseWorkbenchBackup(' '.repeat(MAX_FULL_BACKUP_BYTES + 1))).rejects.toThrow('64 MiB');
  await expect(parseWorkbenchBackup('[' + '0,'.repeat(6_000_001) + '0]')).rejects.toThrow('元素数量');
  await expect(parseWorkbenchBackup(json.replace('"data":{', '"data":{"__proto__":{"polluted":1},'))).rejects.toThrow('危险');
  await expect(parseWorkbenchBackup(json.replace('"data":{', '"data":{"constructor":{},'))).rejects.toThrow('危险');
  await expect(parseWorkbenchBackup(json.replace('"data":{', '"data":{"deep":' + '['.repeat(34) + '0' + ']'.repeat(34) + ','))).rejects.toThrow('嵌套');
  await expect(parseWorkbenchBackup(json.replace('合成备份草稿', '长'.repeat(32_768)))).rejects.toThrow('字符串');
  await expect(parseWorkbenchBackup(json.replace('"revision":2', '"revision":1e999'))).rejects.toThrow('不可无损保存');
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});
