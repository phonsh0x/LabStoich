import { afterEach, expect, test } from 'vitest';
import { addRow, deleteRow, restoreReaction, state, undoDelete, updateRow } from '../../src/ui/model';

const initial = structuredClone(state);
afterEach(() => { Object.assign(state, structuredClone(initial)); });

test.each(['mass', 'volume'] as const)('一步撤销完整恢复%s行、原位置及原始输入', mode => {
  const id = state.rows[1]!.id;
  updateRow(id, { name: 'fixture', eq: 1.05, mw: 101.19, purity: 99, purityKind: 'mass-percent', density: 0.726, temp: 18, mode, actualMassMg: 125, actualVolumeUL: 250, rawInputs: { eq: '1.050', mw: '101.190', density: '0.7260' }, note: 'fixture note' });
  const before = structuredClone(state.rows);
  deleteRow(id);
  expect(state.lastDeleted?.row.id).toBe(id); expect(state.rows.map(r => r.id)).not.toContain(id);
  expect(undoDelete()).toBe(true); expect(state.rows).toStrictEqual(before);
  expect(state.lastDeleted).toBeNull(); expect(undoDelete()).toBe(false);
});

test('删除基准后撤销可恢复基准及实际记录，不覆盖新指定的基准', () => {
  const id = state.baseReagentId!, before = structuredClone(state.rows);
  deleteRow(id); expect(state.baseReagentId).toBeNull();
  undoDelete(); expect(state.baseReagentId).toBe(id); expect(state.rows).toStrictEqual(before);
  deleteRow(id); const newBase = state.rows[0]!.id; state.baseReagentId = newBase;
  undoDelete(); expect(state.baseReagentId).toBe(newBase); expect(state.rows).toStrictEqual(before);
});

test('连续删除仍仅撤销最近一步，不扩展历史系统', () => {
  const first = state.rows[1]!.id, last = state.rows[2]!.id;
  deleteRow(first); deleteRow(last); undoDelete();
  expect(state.rows.some(r => r.id === first)).toBe(false); expect(state.rows.some(r => r.id === last)).toBe(true);
  expect(undoDelete()).toBe(false);
});

test('F5 恢复草稿后，新增行不得占用待撤销的固定投料行和浓度引用', () => {
  const saved = { ...state.rows[1]!, id: 'r6', name: '模拟固定投料' };
  const base = state.baseReagentId!;
  const plan = {
    baseline: { unit: 'mmol' as const, value: 1 },
    fixed: [{ rowId: saved.id, amount: { unit: 'mg' as const, value: 50 } }],
    concentration: { referenceRowId: base, liquidRowIds: [saved.id], kind: 'molar' as const, basis: 'final' as const, value: 0.2 },
  };
  restoreReaction('模拟草稿', [...state.rows, saved], base, plan);
  deleteRow(saved.id);
  const added = addRow({ name: '模拟新增投料' });
  expect(added.id).not.toBe(saved.id);
  expect(undoDelete()).toBe(true);
  expect(state.plan).toEqual(plan);
  expect(state.rows.find(row => row.id === saved.id)?.name).toBe('模拟固定投料');
  expect(new Set(state.rows.map(row => row.id)).size).toBe(state.rows.length);
});
