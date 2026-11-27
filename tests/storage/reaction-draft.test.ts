import { afterEach, expect, test, vi } from 'vitest';
import { decodeReactionDraft, DraftAutosave, loadReactionDraft, parseReactionDraft, serializeReactionDraft } from '../../src/storage/reaction-draft';
import type { DraftStore, ReactionDraft, SaveState } from '../../src/storage/reaction-draft';
import { addRow, deleteRow, restoreReaction, state, undoDelete } from '../../src/ui/model';
import { calculateWorkbench } from '../../src/ui/calculation';
const initial = structuredClone(state);
const draft = (revision = 1): ReactionDraft => ({ schemaVersion: 1, reactionId: 'fixture-reaction', reactionName: 'fixture', reagents: structuredClone(state.rows), baselineReagentId: state.baseReagentId, revision, updatedAt: '2026-11-18T00:00:00Z' });
const journal = (value: string | null = null) => ({ getItem: () => value, setItem: (_key: string, next: string) => { value = next; } });
afterEach(() => { Object.assign(state, structuredClone(initial)); vi.useRealTimers(); });
test('首次没有数据返回null，不保存默认样例', async () => {
  const write = vi.fn(); expect(await loadReactionDraft({ read: async () => undefined, write }, journal())).toBeNull(); expect(write).not.toHaveBeenCalled();
});
test('完整输入/模式/基准/非法草稿JSON往返后重新计算，不保存结果', () => {
  state.rows[0]!.mw = 200; state.rows[0]!.actualMassMg = 125; state.rows[0]!.purity = 80;
  state.rows[1]!.eq = 2.5; state.rows[1]!.mw = null; state.rows[1]!.rawInputs.mw = 'invalid';
  state.rows[1]!.mode = 'volume'; state.rows[1]!.density = 0; state.rows[1]!.purityKind = 'hplc-area-percent'; state.rows[1]!.temp = -10;
  const before = draft(), restored = decodeReactionDraft(serializeReactionDraft(before));
  expect(restored).toStrictEqual(before); expect(restored).not.toBe(before);
  restoreReaction(restored.reactionName, restored.reagents, restored.baselineReagentId);
  expect(calculateWorkbench(state.rows, state.baseReagentId).get(state.rows[1]!.id)!.mmol).toBeCloseTo(1.25);
  expect(calculateWorkbench(state.rows, state.baseReagentId).get(state.rows[1]!.id)!.massMg).toBeNull();
  expect(serializeReactionDraft(before)).not.toContain('theoreticalMassMg');
});
test('切换基准、实际质量/体积、密度来源及未知纯度不变', () => {
  state.baseReagentId = state.rows[2]!.id;
  const row = state.rows[2]!; row.actualVolumeUL = 250; row.actualMassMg = 0; row.purity = null;
  const restored = decodeReactionDraft(serializeReactionDraft(draft()));
  expect(restored.reagents).toStrictEqual(state.rows); expect(restored.baselineReagentId).toBe(row.id);
});
test('读取旧版空纯度草稿，在无纯度原文字段时重新估算', async () => {
  const old = draft();
  const target = old.reagents[1]!;
  Object.assign(target, { mw: 100, eq: 1, purity: null, purityKind: 'unknown', rawInputs: {} });
  const write = vi.fn();
  const restored = await loadReactionDraft({ read: async () => old, write }, journal());
  expect(restored?.reagents[1]).toMatchObject({ purity: null, purityKind: 'unknown', rawInputs: {} });
  expect(calculateWorkbench(restored!.reagents, restored!.baselineReagentId).get(target.id)).toMatchObject({ massMg: 200, purityAssumption: 'missing' });
  expect(write).not.toHaveBeenCalled();
});
test('删除/撤销最终快照及新增ID不会撞恢复ID', () => {
  const before = draft(); deleteRow(state.rows[1]!.id); undoDelete(); expect(draft().reagents).toStrictEqual(before.reagents);
  restoreReaction('fixture', before.reagents, before.baselineReagentId); const added = addRow(); expect(state.rows.filter(r => r.id === added.id)).toHaveLength(1);
});
test.each([null, { schemaVersion: 99 }, { ...draft(), reagents: [] }, { ...draft(), baselineReagentId: 'missing' }])('损坏/未来版本不能作为有效草稿 %j', value => { expect(() => parseReactionDraft(value)).toThrow(); });
test('非法JSON、NaN和重复ID不静默修正', () => {
  expect(() => decodeReactionDraft('{broken')).toThrow();
  const d = draft(); d.reagents[0]!.mw = NaN; expect(() => serializeReactionDraft(d)).toThrow();
  expect(() => parseReactionDraft({ ...draft(), reagents: [state.rows[0], state.rows[0]] })).toThrow();
});
test('恢复较新同步日志；任一副本损坏/读取失败均不覆盖', async () => {
  const write = vi.fn(), store: DraftStore = { read: async () => draft(1), write };
  expect((await loadReactionDraft(store, journal(serializeReactionDraft(draft(2)))))?.revision).toBe(2);
  await expect(loadReactionDraft(store, journal('{bad'))).rejects.toThrow();
  await expect(loadReactionDraft({ ...store, read: async () => { throw Error('read failed'); } }, journal())).rejects.toThrow('read failed');
  await expect(loadReactionDraft(store, journal(serializeReactionDraft({ ...draft(), reactionName: 'conflict' })))).rejects.toThrow('冲突');
  expect(write).not.toHaveBeenCalled();
});
test('快速编辑只写最新版本，同步日志即时保留，只有事务完成后已保存', async () => {
  vi.useFakeTimers(); const write = vi.fn(async (_draft: ReactionDraft) => {}), states: SaveState[] = [], j = journal();
  const saver = new DraftAutosave({ read: async () => undefined, write }, j, s => states.push(s));
  saver.changed(draft(1)); saver.changed(draft(2)); saver.changed(draft(3));
  expect(decodeReactionDraft(j.getItem()!).revision).toBe(3); expect(write).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(350); expect(write).toHaveBeenCalledTimes(1); expect(write.mock.calls[0]![0].revision).toBe(3); expect(states.at(-1)).toBe('saved');
});
test('异步写入串行，旧写入完成不标记新输入已保存', async () => {
  const versions: number[] = [], states: SaveState[] = []; let release!: () => void;
  const first = new Promise<void>(resolve => { release = resolve; });
  const saver = new DraftAutosave({ read: async () => undefined, write: async d => { versions.push(d.revision); if (d.revision === 1) await first; } }, journal(), s => states.push(s));
  saver.changed(draft(1)); const done = saver.flush(); saver.changed(draft(2)); expect(versions).toEqual([1]); expect(states).not.toContain('saved'); release(); await done;
  expect(versions).toEqual([1, 2]); expect(states.filter(s => s === 'saved')).toHaveLength(1);
});
test('写入失败不显示已保存，日志保留且可再次flush', async () => {
  let fail = true; const statuses: SaveState[] = [], j = journal();
  const saver = new DraftAutosave({ read: async () => undefined, write: async () => { if (fail) throw Error('quota'); } }, j, s => statuses.push(s));
  saver.changed(draft()); await saver.flush(); expect(statuses.at(-1)).toBe('failed'); expect(statuses).not.toContain('saved'); expect(j.getItem()).not.toBeNull();
  fail = false; await saver.flush(); expect(statuses.at(-1)).toBe('saved');
});
test('恢复日志配额失败立即告警，不把防抖窗口当已保存', () => {
  vi.useFakeTimers(); const statuses: SaveState[] = [];
  const saver = new DraftAutosave({ read: async () => undefined, write: async () => {} }, { setItem: () => { throw Error('quota'); } }, s => statuses.push(s));
  saver.changed(draft()); expect(saver.closeSafe).toBe(false); expect(statuses.at(-1)).toBe('failed');
});

test('当前输入不能无损保存时旧事务完成不冒称已保存', async () => {
  let release!: () => void; const wait = new Promise<void>(resolve => { release = resolve; }), statuses: SaveState[] = [];
  const saver = new DraftAutosave({ read: async () => undefined, write: async () => wait }, journal(), s => statuses.push(s));
  saver.changed(draft()); const writing = saver.flush(); saver.invalidate('fixture invalid draft'); release(); await writing;
  expect(statuses.at(-1)).toBe('failed'); expect(statuses).not.toContain('saved'); expect(saver.closeSafe).toBe(false);
});

test('库存来源/确认/参考温度/组成快照保留，不升级核验或默认温度', () => {
  const d = draft();
  d.reagents[0]!.densitySelection = { kind: 'inventory', binding: { inventoryItemId: 'fixture-bottle', referenceIds: [], bottleDensity: null }, context: { compounds: [], items: [], references: [] }, request: { kind: 'bottle', confirmation: { compositionReview: 'unknown', evidence: null, acceptUncorrectedReference: false, conflictReason: null } } };
  const selection = d.reagents[0]!.densitySelection;
  if (selection.kind !== 'inventory') throw Error('fixture');
  for (const temperature of [null, 25]) (selection.context.references as unknown[]).push({ id: `fixture-${temperature}`, compoundId: 'fixture-c', value: 0.8, unit: 'g/mL', referenceTemperatureC: temperature, compositionCondition: 'fixture mixture condition', applicableTemperatureRangeC: null, notes: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture source', fields: ['value', 'compositionCondition'] }] });
  expect(decodeReactionDraft(serializeReactionDraft(d)).reagents).toStrictEqual(d.reagents);
});
