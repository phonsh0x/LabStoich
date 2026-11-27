import { expect, expectTypeOf, test } from 'vitest';
import { weighingMassFromPureMass, effectiveMassFromWeighedMass, effectiveAmountFromWeighedMass, resolveCalculationPurity } from '../../src/calculator/purity';
import { massFromAmount, amountFromMass } from '../../src/calculator/mass-amount';
import { calculateAmounts } from '../../src/calculator/calculate-amounts';
import type { CalculationResult, WeighingMassResult, EffectiveMassResult, EffectiveAmountResult } from '../../src/calculator/types';

const mw = (value = 200) => ({ kind: 'average' as const, value, unit: 'g/mol' as const });
const q = (value: number, unit = 'mg') => ({ value, unit });

test.each(['unknown', 'mass-percent'] as const)('空纯度 %s 只生成计算假设', kind => {
  expect(resolveCalculationPurity(null, kind)).toEqual({ status: 'assumed', effectivePercent: 100, reason: 'missing' });
});
test.each([100, 99, 95, 99.5])('质量纯度 %s%% 用于一次质量修正', percent => {
  const resolved = resolveCalculationPurity(percent, 'mass-percent');
  expect(resolved).toEqual({ status: 'provided', effectivePercent: percent });
  if (resolved.status !== 'provided') throw new Error('预期显式提供质量纯度');
  near(weighing(weighingMassFromPureMass(q(150), resolved.effectivePercent)).value, 150 / (percent / 100));
});
test.each(['hplc-area-percent', 'assay-percent', 'other'] as const)('非质量指标 %s 保持独立，可使用另有的质量纯度', kind => {
  expect(resolveCalculationPurity(98, kind)).toEqual({ status: 'assumed', effectivePercent: 100, reason: 'non-mass-indicator' });
  expect(resolveCalculationPurity(98, kind, 95)).toEqual({ status: 'provided', effectivePercent: 95 });
  expect(resolveCalculationPurity(98, kind, 101)).toMatchObject({ status: 'error', errors: [{ path: 'confirmedMassPurityPercent', code: 'out-of-range' }] });
});
test.each([0, -1, 101, NaN, Infinity, '非法值', '95'])('非法纯度 %j 即使另有确认值也不回退', percent => {
  expect(resolveCalculationPurity(percent, 'mass-percent').status).toBe('error');
  expect(resolveCalculationPurity(percent, 'hplc-area-percent', 95).status).toBe('error');
});

function near(value: number, expected: number) {
  expect(Number.isFinite(value)).toBe(true);
  if (expected > 0) expect(value).toBeGreaterThan(0);
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE, Math.abs(expected) * (5 * Number.EPSILON)));
}
function weighing(result: WeighingMassResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期应称量成功');
  return result.requiredWeighingMass;
}
function effective(result: EffectiveMassResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期有效质量成功');
  return result.effectiveMass;
}
function amount(result: EffectiveAmountResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期有效量成功');
  expect(result.effectiveAmount.unit).toBe('mmol');
  return result.effectiveAmount.value;
}
function errors(result: WeighingMassResult | EffectiveMassResult | EffectiveAmountResult) {
  expect(result.status).toBe('error');
  if (result.status !== 'error') throw new Error('预期错误');
  return result.errors;
}
test('A：0.5mmol/MW200纯质量100mg，80%应称量125mg', () => {
  const pure = massFromAmount(0.5, mw(), 'mg');
  expect(pure.status).toBe('success');
  if (pure.status !== 'success') return;
  near(pure.mass.value, 100);
  near(weighing(weighingMassFromPureMass(pure.mass, 80)).value, 125);
});
test.each([[125, 'mg'], [0.125, 'g']] as const)('B：实际%s%s/80%%得有效100mg和0.5mmol', (value, unit) => {
  const result = effective(effectiveMassFromWeighedMass(q(value, unit), 80));
  expect(result.unit).toBe(unit);
  near(result.value, unit === 'g' ? 0.1 : 100);
  near(amount(effectiveAmountFromWeighedMass(q(value, unit), mw(), 80)), 0.5);
});
test.each([95, 99.9, 100, 0.95])('C/D：百分数%s保持完整精度，正反向误差合理', p => {
  const result = weighing(weighingMassFromPureMass(q(100), p));
  near(result.value, 100 * (100 / p));
  near(effective(effectiveMassFromWeighedMass(result, p)).value, 100);
  if (p === 100) expect(result.value).toBe(100);
});
test('0.95明确是0.95%，不是95%；未知不得伪装100%', () => {
  near(weighing(weighingMassFromPureMass(q(100), 0.95)).value, 10526.315789473685);
  expect(errors(weighingMassFromPureMass(q(100), null))[0]?.code).toBe('required');
});
test('极小合法百分数不先P/100：可恢复称量/有效mmol通过', () => {
  near(weighing(weighingMassFromPureMass(q(Number.MIN_VALUE), Number.MIN_VALUE)).value, 100);
  near(amount(effectiveAmountFromWeighedMass(q(1), mw(Number.MIN_VALUE), Number.MIN_VALUE)), 0.01);
  near(amount(effectiveAmountFromWeighedMass(q(1, 'g'), mw(Number.MIN_VALUE), Number.MIN_VALUE)), 10);
  expect(errors(effectiveMassFromWeighedMass(q(1), Number.MIN_VALUE))[0]?.code).toBe('numeric-underflow');
});
test('极大值/100%不产生可避免的中间溢出', () => {
  near(weighing(weighingMassFromPureMass(q(Number.MAX_VALUE), 100)).value, Number.MAX_VALUE);
  near(effective(effectiveMassFromWeighedMass(q(Number.MAX_VALUE), 100)).value, Number.MAX_VALUE);
  near(amount(effectiveAmountFromWeighedMass(q(Number.MAX_VALUE, 'g'), mw(Number.MAX_VALUE), 100)), 1000);
});
test('真实溢出/非零下溢定位输出且不泄露部分成功', () => {
  const cases = [
    [weighingMassFromPureMass(q(Number.MAX_VALUE), 80), 'numeric-overflow', 'requiredWeighingMass.value'],
    [effectiveMassFromWeighedMass(q(Number.MIN_VALUE), 1), 'numeric-underflow', 'effectiveMass.value'],
    [effectiveAmountFromWeighedMass(q(1), mw(Number.MIN_VALUE), 100), 'numeric-overflow', 'effectiveAmount.value'],
    [effectiveAmountFromWeighedMass(q(Number.MIN_VALUE), mw(Number.MAX_VALUE), Number.MIN_VALUE), 'numeric-underflow', 'effectiveAmount.value'],
  ] as const;
  for (const [result, code, path] of cases) {
    expect(errors(result)[0]).toMatchObject({ code, path, reagentId: null });
    expect(Object.keys(result)).toEqual(['status', 'errors']);
  }
});
test.each([0, -1, 100.1, NaN, Infinity, -Infinity, '', '95', null, undefined, {}])('三个入口均拒绝非法或缺失P %j', p => {
  for (const result of [weighingMassFromPureMass(q(100), p), effectiveMassFromWeighedMass(q(125), p), effectiveAmountFromWeighedMass(q(125), mw(), p)]) {
    const error = errors(result)[0];
    expect(error).toMatchObject({ field: 'massPurityPercent', path: 'massPurityPercent', reagentId: null });
    expect(error?.code).toBe(p == null ? 'required' : typeof p !== 'number' ? 'invalid-type' : !Number.isFinite(p) ? 'not-finite' : 'out-of-range');
  }
});
test('零质量合法但不跳过未知/零纯度检查', () => {
  expect(weighing(weighingMassFromPureMass(q(0), 80)).value).toBe(0);
  expect(effective(effectiveMassFromWeighedMass(q(0), 80)).value).toBe(0);
  expect(amount(effectiveAmountFromWeighedMass(q(0), mw(), 80))).toBe(0);
  for (const p of [null, 0]) expect(errors(weighingMassFromPureMass(q(0), p))[0]?.field).toBe('massPurityPercent');
});
test.each([-1, NaN, Infinity, '100', null, undefined])('质量错误%s按语义角色定位，不改变输入', value => {
  const pureMass = { value, unit: 'mg' };
  expect(errors(weighingMassFromPureMass(pureMass, 80))[0]?.path).toBe('pureMass.value');
  expect(errors(effectiveMassFromWeighedMass(pureMass, 80))[0]?.path).toBe('weighedMass.value');
  expect(errors(effectiveAmountFromWeighedMass(pureMass, mw(), 80))[0]?.path).toBe('weighedMass.value');
});
test('单位/缺字段/无效MW/精确质量沿用既有严格规则', () => {
  expect(errors(weighingMassFromPureMass(q(100, 'kg'), 80))[0]?.code).toBe('invalid-unit');
  expect(errors(effectiveAmountFromWeighedMass({}, mw(), 80))[0]?.path).toBe('weighedMass.value');
  for (const value of [0, -1, NaN, Infinity, null]) {
    expect(errors(effectiveAmountFromWeighedMass(q(125), { ...mw(), value }, 80))[0]?.field).toBe('averageMolarMass');
  }
  expect(errors(effectiveAmountFromWeighedMass(q(125), { kind: 'monoisotopic', value: 200, unit: 'Da' }, 80))[0]?.code).toBe('invalid-mass-kind');
});
test('纯度只修正一次，基准有效量进入eq后不再次乘基准纯度', () => {
  const base = amount(effectiveAmountFromWeighedMass(q(125), mw(), 80));
  const normalized = {
    baseReagentId: 'base', baseMassMg: 125,
    reagents: ['base', 'target'].map((id, i) => ({ id, equivalents: i ? 1.05 : 1, averageMolarMass: mw(), purityFraction: i ? 0.5 : 0.8, densityGPerMl: null })),
  };
  const amounts = calculateAmounts(normalized, base);
  expect(amounts.status).toBe('success');
  if (amounts.status !== 'success') return;
  near(amounts.reagents[1]!.amountMmol, 0.525);
  const pure = massFromAmount(amounts.reagents[1]!.amountMmol, mw(), 'mg');
  if (pure.status !== 'success') throw new Error('预期理论质量成功');
  near(weighing(weighingMassFromPureMass(pure.mass, 50)).value, 210);
  const effectiveMass = effective(effectiveMassFromWeighedMass(q(125), 80));
  const uncorrected = amountFromMass(effectiveMass, mw());
  if (uncorrected.status !== 'success') throw new Error('预期量成功');
  near(uncorrected.amount.value, base); // 两种正确路径相同，不能把effectiveMass再送含纯度入口。
});
test('100%与既有MW/mmol一致，冻结对象和纯度不会被写回', () => {
  const weight = Object.freeze(mw());
  const quantity = Object.freeze(q(0.125, 'g'));
  const before = structuredClone({ weight, quantity });
  weighingMassFromPureMass(quantity, 95); effectiveMassFromWeighedMass(quantity, 95);
  const corrected = amount(effectiveAmountFromWeighedMass(quantity, weight, 100));
  const old = amountFromMass(quantity, weight);
  if (old.status !== 'success') throw new Error('预期旧模块成功');
  near(corrected, old.amount.value);
  expect({ weight, quantity }).toStrictEqual(before);
  expectTypeOf<Extract<EffectiveAmountResult, { status: 'error' }>>().toEqualTypeOf<Extract<CalculationResult, { status: 'error' }>>();
});
