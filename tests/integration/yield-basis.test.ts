import { expect, test } from 'vitest';
import { reactionRecord } from '../../src/history/workspace';
import { validYieldSetup, type YieldSetup } from '../../src/history/yield-record';
import { calculateWorkbench } from '../../src/ui/calculation';
import { blankReactionRow } from '../../src/ui/model';
import { buildReactantSnapshot, yieldBasisIssue } from '../../src/ui/yield-basis';

function fixture(basis: 'actual' | 'plan' = 'actual', legacy = false) {
  const base = { ...blankReactionRow(), name: '模拟基准', mw: 100, actualMassMg: 100,
    purityKind: 'mass-percent' as const, purity: 100 };
  const other = { ...base, id: 'other', name: '模拟目标' };
  const now = '2026-12-14T00:00:00.000Z';
  const record = reactionRecord({
    schemaVersion: 3, reactionId: 'synthetic', reactionName: '模拟反应', reagents: [base, other],
    baselineReagentId: base.id, updatedAt: now, revision: 1, plan: { baseline: { unit: 'mmol', value: 2 }, fixed: [] },
  }, { projectId: 'project', seriesId: null }, now);
  const planned = basis === 'plan' ? calculateWorkbench(record.draft.reagents, base.id, undefined, record.draft.plan) : null;
  const snapshot = buildReactantSnapshot(record, record.draft.reagents[0]!, basis, 2, planned, legacy);
  const setup: YieldSetup = { basis, reactants: [snapshot], productCoefficient: 1, productSource: '模拟输入' };
  return { record, setup, row: record.draft.reagents[0]! };
}

test.each([true, false])('F2 兼容未变化的实际投料，发生变化时保留原快照，旧版=%s', legacy => {
  const { record, setup, row } = fixture('actual', legacy);
  const frozen = structuredClone(setup);
  expect(validYieldSetup(setup)).toBe(true);
  expect(yieldBasisIssue(record, setup)).toBeNull();
  row.note = '无关备注';
  expect(yieldBasisIssue(record, setup)).toBeNull();
  row.actualMassMg = 200;
  expect(yieldBasisIssue(record, setup)).toContain('2 mmol');
  row.purity = 50; // 重新得到 1 mmol，计量依据已经不同
  expect(yieldBasisIssue(record, setup)).toContain('重新确认');
  row.actualMassMg = null;
  expect(yieldBasisIssue(record, setup)).toContain('无效');
  expect(yieldBasisIssue(record, { ...setup, basis: 'manual' })).toBeNull();
  expect(setup).toEqual(frozen);
});

test('F2 计划量独立于实际量，删除参与行、换基准、改规模均要求重新确认', () => {
  const { record, setup, row } = fixture('plan');
  row.actualMassMg = 400;
  expect(yieldBasisIssue(record, setup)).toBeNull();
  const draft = record.draft;
  record.draft = { ...draft, plan: { baseline: { unit: 'mmol', value: 3 }, fixed: [] } };
  expect(yieldBasisIssue(record, setup)).toContain('3 mmol');
  record.draft = { ...draft, baselineReagentId: 'other' };
  expect(yieldBasisIssue(record, setup)).toContain('重新确认');
  record.draft = { ...draft, baselineReagentId: 'other', reagents: draft.reagents.slice(1) };
  expect(yieldBasisIssue(record, setup)).toContain('移除');
});
