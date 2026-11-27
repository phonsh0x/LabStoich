import { expect, test } from 'vitest';
import { backupFilename, commitBackup, createBackup, MAX_BACKUP_BYTES, parseBackup } from '../../src/storage/backup';
import { DraftAutosave } from '../../src/storage/reaction-draft';
import type { DraftStore, ReactionDraft } from '../../src/storage/reaction-draft';
import { defaultLayout, state } from '../../src/ui/model';
import { calculateWorkbench } from '../../src/ui/calculation';
const reaction = (): ReactionDraft => ({ schemaVersion: 1, reactionId: 'fixture', reactionName: 'fixture reaction', reagents: structuredClone(state.rows), baselineReagentId: state.baseReagentId, updatedAt: '2026-11-18T00:00:00Z', revision: 1 });
const backup = () => createBackup(reaction(), defaultLayout(), '2026-11-18T01:02:03.000Z');
const storage = (): Storage => { const values = new Map<string, string>(); return { length: 0, key: () => null, clear: () => values.clear(), removeItem: k => { values.delete(k); }, getItem: k => values.get(k) ?? null, setItem: (k, v) => { values.set(k, v); } }; };
test('完整备份往返，三个版本独立、UTC文件名、输入/顺序/基准不变', () => {
  const r = reaction(); r.reagents[0]!.eq = 0; r.reagents[1]!.mw = null; r.reagents[1]!.rawInputs.mw = 'bad <script>draft</script>'; r.reagents[2]!.actualVolumeUL = 0; r.reagents[2]!.purityKind = 'hplc-area-percent';
  const layout = defaultLayout(); layout.preset = 'custom'; layout.order.reverse(); layout.width.eq = 128; layout.visible.density = true;
  const b = createBackup(r, layout), restored = parseBackup(JSON.stringify(b));
  expect(restored).toStrictEqual(b); expect(restored.data.reaction).toStrictEqual(r); expect(restored.data.layout).toStrictEqual(layout);
  expect(b.formatVersion).toBe(1); expect(b.data.reaction.schemaVersion).toBe(1); expect(b.applicationVersion).toBe('0.0.0');
  expect(backupFilename('2026-11-18T01:02:03.000Z')).toBe('LabStoich-Backup-20261118-010203.json');
});
test('恢复后重算核心结果一致，不备份结果', () => {
  const b = backup(), r = parseBackup(JSON.stringify(b)).data.reaction;
  expect(calculateWorkbench(r.reagents, r.baselineReagentId)).toStrictEqual(calculateWorkbench(b.data.reaction.reagents, b.data.reaction.baselineReagentId));
  expect(JSON.stringify(b)).not.toContain('theoreticalMassMg');
});
test('JSON 保留空纯度和非质量指标，恢复后以同样依据重算', () => {
  const original = reaction();
  Object.assign(original.reagents[1]!, { mw: 100, eq: 1, purity: null, purityKind: 'unknown', rawInputs: { purity: '' } });
  Object.assign(original.reagents[2]!, { purity: 99, purityKind: 'hplc-area-percent', rawInputs: { purity: '99' } });
  const calculate = (r: ReactionDraft) => calculateWorkbench(r.reagents, r.baselineReagentId);
  const before = calculate(original);
  const raw = JSON.stringify(createBackup(original, defaultLayout()));
  const restored = parseBackup(raw).data.reaction;
  expect(restored.reagents).toStrictEqual(original.reagents);
  expect(raw).not.toContain('purityAssumption');
  expect(raw).not.toContain('effectivePercent');
  expect(restored.reagents[1]).toMatchObject({ purity: null, purityKind: 'unknown', rawInputs: { purity: '' } });
  expect(before.get(original.reagents[1]!.id)).toMatchObject({ massMg: 200, purityAssumption: 'missing' });
  expect(before.get(original.reagents[2]!.id)).toMatchObject({ purityAssumption: 'non-mass-indicator' });
  expect(calculate(restored)).toStrictEqual(before);
});
test('库存密度来源/参考温度/条件和确认均保留，导出不修改输入', () => {
  const source = reaction();
  const r = { ...source, reagents: source.reagents.map((row, i) => i === 0 ? { ...row, inventoryItemId: 'fixture-bottle' } : row) };
  r.reagents[0]!.densitySelection = { kind: 'inventory', binding: { inventoryItemId: 'fixture-bottle', referenceIds: ['fixture-density'], bottleDensity: null }, context: { compounds: [], items: [], references: [{ id: 'fixture-density', compoundId: 'fixture-c', value: 0.8, unit: 'g/mL', referenceTemperatureC: 25, compositionCondition: 'fixture mixture', applicableTemperatureRangeC: null, notes: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 'source', kind: 'user-input', reference: 'fixture label', fields: ['value', 'referenceTemperatureC', 'compositionCondition'] }] }] }, request: { kind: 'none' } };
  const before = structuredClone(r), result = parseBackup(JSON.stringify(createBackup(r, defaultLayout())));
  expect(r).toStrictEqual(before); expect(result.data.reaction).toStrictEqual(before);
});
test.each(['', '{', 'null', '[]', 'not json', '{"format":"other"}'])('错误文件不被接受：%s', text => { expect(() => parseBackup(text)).toThrow(); });
test.each(['formatVersion', 'applicationVersion', 'createdAt', 'data'])('必要字段%s缺失', key => { const b = backup() as unknown as Record<string, unknown>; delete b[key]; expect(() => parseBackup(JSON.stringify(b))).toThrow(); });
test('版本、重复/危险ID、非法基准、未知草稿版本严格拒绝', () => {
  const b = backup();
  expect(() => parseBackup(JSON.stringify({ ...b, formatVersion: 2 }))).toThrow();
  expect(() => parseBackup(JSON.stringify({ ...b, data: { ...b.data, reaction: { ...b.data.reaction, schemaVersion: 2 } } }))).toThrow();
  for (const patch of [{ baselineReagentId: 'missing' }, { reagents: [b.data.reaction.reagents[0], b.data.reaction.reagents[0]] }, { reagents: [{ ...b.data.reaction.reagents[0], id: '\"] evil' }] }]) expect(() => parseBackup(JSON.stringify({ ...b, data: { ...b.data, reaction: { ...b.data.reaction, ...patch } } }))).toThrow();
});
test('10MiB字节边界、过深对象及危险属性拒绝', () => {
  expect(() => parseBackup(' '.repeat(MAX_BACKUP_BYTES + 1) + '{}')).toThrow('10MiB');
  expect(() => parseBackup('{"__proto__":{}}')).toThrow('危险');
  expect(() => parseBackup('{"constructor":{}}')).toThrow('危险');
  expect(() => parseBackup('['.repeat(34) + '0' + ']'.repeat(34))).toThrow('嵌套');
  expect(({} as Record<string, unknown>).polluted).toBeUndefined();
});
test('布局验证不静默丢自定义布局，未知模块需新版格式', () => {
  const b = backup();
  for (const layout of [{}, { ...b.data.layout, order: ['name'] }, { ...b.data.layout, width: { ...b.data.layout!.width, eq: -1 } }]) expect(() => parseBackup(JSON.stringify({ ...b, data: { ...b.data, layout } }))).toThrow();
  expect(() => parseBackup(JSON.stringify({ ...b, data: { ...b.data, compounds: [] } }))).toThrow();
  expect(parseBackup(JSON.stringify({ ...b, data: { ...b.data, layout: null } })).data.layout).toBeNull();
});
test('当前写入失败不能开始覆盖，原状态不变', async () => {
  let replaced = false; const s = storage();
  const store: DraftStore = { read: async () => undefined, write: async () => { throw Error('quota'); }, replace: async () => { replaced = true; } };
  const saver = new DraftAutosave(store, s, () => {}); saver.changed(reaction());
  await expect(commitBackup(backup(), 3, store, saver, s, 'layout')).rejects.toThrow('尚未成功保存'); expect(replaced).toBe(false);
});
test('恢复事务失败不更改日志/旧数据', async () => {
  const old = reaction(), s = storage(); s.setItem('journal', 'old');
  const store: DraftStore = { read: async () => old, write: async () => {}, replace: async () => { throw Error('transaction aborted'); }, recover: async () => {} };
  const saver = new DraftAutosave(store, s, () => {});
  await expect(commitBackup(backup(), 3, store, saver, s, 'layout')).rejects.toThrow('aborted'); expect(await store.read()).toBe(old); expect(s.getItem('journal')).toBe('old');
});
test('先结束旧写入再恢复，恢复不沿用备份旧revision且不修改文件', async () => {
  const calls: string[] = [], s = storage(); let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const store: DraftStore = { read: async () => undefined, write: async () => { calls.push('old-start'); await wait; calls.push('old-end'); }, replace: async d => { calls.push('restore-' + d.revision); }, recover: async () => { calls.push('synchronize'); } };
  const saver = new DraftAutosave(store, s, () => {}), b = backup(), before = structuredClone(b);
  saver.changed(reaction()); void saver.flush(); const restoring = commitBackup(b, 5, store, saver, s, 'layout');
  expect(calls).toEqual(['old-start']); release(); const result = await restoring;
  expect(calls).toEqual(['old-start', 'old-end', 'restore-5', 'synchronize']); expect(result.synchronizationError).toBeNull(); expect(b).toStrictEqual(before);
});
test('辅助日志失败区分已提交与回滚，返回警告供上层暂停保存', async () => {
  let committed = false; const s = storage();
  const store: DraftStore = { read: async () => undefined, write: async () => {}, replace: async () => { committed = true; }, recover: async () => { throw Error('localStorage blocked'); } };
  const result = await commitBackup(backup(), 2, store, new DraftAutosave(store, s, () => {}), s, 'layout');
  expect(committed).toBe(true); expect(result.synchronizationError).toContain('blocked');
});
