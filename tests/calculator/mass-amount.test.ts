import { expect, expectTypeOf, test } from 'vitest';
import { massFromAmount, amountFromMass } from '../../src/calculator/mass-amount';
import { convertMass } from '../../src/calculator/convert-mass';
import type { AverageMolarMass, CalculationResult, MolarAmountResult, MassConversionResult } from '../../src/calculator/types';

const mw = (value = 200): AverageMolarMass => ({ kind: 'average', value, unit: 'g/mol' });
function mass(result: MassConversionResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期质量成功');
  return result.mass;
}
function amount(result: MolarAmountResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期量成功');
  expect(result.amount.unit).toBe('mmol');
  return result.amount.value;
}
function errors(result: MassConversionResult | MolarAmountResult) {
  expect(result.status).toBe('error');
  if (result.status !== 'error') throw new Error('预期失败');
  expect(result.errors.length).toBeGreaterThan(0);
  return result.errors;
}
function near(value: number, expected: number) {
  expect(Number.isFinite(value)).toBe(true);
  if (expected > 0) expect(value).toBeGreaterThan(0);
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE, Math.abs(expected) * (3 * Number.EPSILON)));
}

test.each([[200, 0.5, 100, 0.1], [101.19, 1.5, 151.785, 0.151785]])('A/B：MW%s与%smmol得mg/g并正反向计算', (weight, n, mg, g) => {
  const a = mass(massFromAmount(n, mw(weight), 'mg'));
  const b = mass(massFromAmount(n, mw(weight), 'g'));
  expect(a.unit).toBe('mg'); expect(b.unit).toBe('g');
  near(a.value, mg); near(b.value, g);
  near(amount(amountFromMass(a, mw(weight))), n);
  near(amount(amountFromMass(b, mw(weight))), n);
});
test.each([[100, 'mg'], [0.1, 'g']] as const)('C/D：%s%s / MW200=0.5mmol', (value, unit) => {
  near(amount(amountFromMass({ value, unit }, mw())), 0.5);
});
test.each([0, -0])('零量/零质量%s合法，仍必须验证MW', zero => {
  expect(mass(massFromAmount(zero, mw(), 'mg')).value).toBe(0);
  expect(amount(amountFromMass({ value: zero, unit: 'g' }, mw()))).toBe(0);
  expect(errors(massFromAmount(zero, mw(0), 'mg'))[0]?.field).toBe('averageMolarMass');
  expect(errors(amountFromMass({ value: zero, unit: 'g' }, mw(0)))[0]?.field).toBe('averageMolarMass');
});
test('g路径不被中间mg溢出误拒绝', () => {
  const a = mass(massFromAmount(Number.MAX_VALUE, mw(1000), 'g'));
  near(a.value, Number.MAX_VALUE);
  expect(errors(massFromAmount(Number.MAX_VALUE, mw(1000), 'mg'))[0]?.code).toBe('numeric-overflow');
  expect(errors(convertMass({ value: Number.MAX_VALUE, unit: 'g' }, 'mg'))[0]?.code).toBe('numeric-overflow');
  near(amount(amountFromMass({ value: Number.MAX_VALUE, unit: 'g' }, mw(1000))), Number.MAX_VALUE);
});
test('合法极小值与因子抵消，不设置任意上下限', () => {
  near(mass(massFromAmount(Number.MIN_VALUE, mw(1000), 'g')).value, Number.MIN_VALUE);
  near(amount(amountFromMass({ value: Number.MIN_VALUE, unit: 'mg' }, mw(Number.MIN_VALUE))), 1);
  near(amount(amountFromMass({ value: Number.MIN_VALUE, unit: 'g' }, mw(Number.MIN_VALUE))), 1000);
});
test('双向明确拒绝真实溢出与非零下溢，错误无部分结果', () => {
  const cases = [
    [massFromAmount(Number.MAX_VALUE, mw(2), 'mg'), 'numeric-overflow', 'mass.value'],
    [massFromAmount(Number.MIN_VALUE, mw(Number.MIN_VALUE), 'mg'), 'numeric-underflow', 'mass.value'],
    [amountFromMass({ value: Number.MAX_VALUE, unit: 'mg' }, mw(Number.MIN_VALUE)), 'numeric-overflow', 'amount.value'],
    [amountFromMass({ value: Number.MIN_VALUE, unit: 'mg' }, mw(Number.MAX_VALUE)), 'numeric-underflow', 'amount.value'],
  ] as const;
  for (const [result, code, path] of cases) {
    expect(errors(result)[0]).toMatchObject({ code, path, reagentId: null });
    expect('amount' in result || 'mass' in result).toBe(false);
  }
});
test.each([NaN, Infinity, -Infinity, -1, '1', '', null, undefined])('非法mmol %s不静默转换', value => {
  const error = errors(massFromAmount(value, mw(), 'mg'))[0];
  expect(error).toMatchObject({ field: 'amountMmol', path: 'amountMmol', reagentId: null });
  expect(error?.code).toBe(value == null ? 'required' : typeof value !== 'number' ? 'invalid-type' : !Number.isFinite(value) ? 'not-finite' : 'out-of-range');
});
test.each([NaN, Infinity, -Infinity, -1, '1', '', null, undefined])('非法质量%s保留TASK-007错误定位', value => {
  const error = errors(amountFromMass({ value, unit: 'mg' }, mw()))[0];
  expect(error).toMatchObject({ field: 'massValue', path: 'mass.value' });
  expect(error?.code).toBe(value == null ? 'required' : typeof value !== 'number' ? 'invalid-type' : !Number.isFinite(value) ? 'not-finite' : 'out-of-range');
});
test.each([0, -1, NaN, Infinity, -Infinity, '200', null, undefined])('双向拒绝非法MW.value %s', value => {
  for (const result of [massFromAmount(1, { ...mw(), value }, 'mg'), amountFromMass({ value: 1, unit: 'g' }, { ...mw(), value })]) {
    expect(errors(result)[0]).toMatchObject({ field: 'averageMolarMass', path: 'averageMolarMass.value' });
  }
});
test.each([null, undefined, 200, '200', []])('MW容器%s不隐式解释为average/g/mol', value => {
  for (const result of [massFromAmount(1, value, 'mg'), amountFromMass({ value: 1, unit: 'mg' }, value)]) {
    expect(errors(result)[0]).toMatchObject({ field: 'averageMolarMass', path: 'averageMolarMass' });
  }
});
test.each([
  ['kind', 'monoisotopic', 'invalid-mass-kind'], ['unit', 'Da', 'invalid-unit'],
  ['kind', null, 'required'], ['unit', undefined, 'required'],
  ['kind', 1, 'invalid-type'], ['unit', 1, 'invalid-type'],
] as const)('双向拒绝MW.%s=%s', (key, value, code) => {
  for (const result of [massFromAmount(1, { ...mw(), [key]: value }, 'g'), amountFromMass({ value: 1, unit: 'g' }, { ...mw(), [key]: value })]) {
    expect(errors(result)[0]).toMatchObject({ code, path: `averageMolarMass.${key}` });
  }
});
test.each(['kg', 'mmol', 'MG', '', null, undefined, 1])('非法源/目标单位%s不自动修复', unit => {
  expect(errors(massFromAmount(1, mw(), unit))[0]).toMatchObject({ field: 'targetMassUnit', path: 'targetUnit' });
  expect(errors(amountFromMass({ value: 1, unit }, mw()))[0]).toMatchObject({ field: 'massUnit', path: 'mass.unit' });
});
test('缺失自身字段、继承字段及额外字段均拒绝', () => {
  expect(errors(amountFromMass({}, mw())).map(e => e.path)).toEqual(['mass.value', 'mass.unit']);
  const inherited: unknown = Object.create(mw());
  expect(errors(massFromAmount(1, inherited, 'mg')).map(e => e.path)).toEqual(['averageMolarMass.kind', 'averageMolarMass.unit', 'averageMolarMass.value']);
  for (const key of ['kind', 'unit', 'value']) {
    const weight: Record<string, unknown> = { ...mw() }; delete weight[key];
    expect(errors(massFromAmount(1, weight, 'mg'))[0]?.path).toBe(`averageMolarMass.${key}`);
  }
  expect(errors(massFromAmount(1, { ...mw(), extra: true }, 'mg'))[0]?.code).toBe('unexpected-field');
  expect(errors(amountFromMass({ value: 1, unit: 'mg', mw: 200 }, mw()))[0]?.code).toBe('unexpected-field');
});
test('聚合错误顺序稳定，错误类型共享既有契约', () => {
  expect(errors(massFromAmount(-1, mw(0), 'kg')).map(e => e.path)).toEqual(['amountMmol', 'averageMolarMass.value', 'targetUnit']);
  expectTypeOf<Extract<MolarAmountResult, { status: 'error' }>>()
    .toEqualTypeOf<Extract<CalculationResult, { status: 'error' }>>();
});
test.each([[0.123456789, 101.19], [1e-200, 1e100], [1e200, 1e-100]])('单位一致性与往返：%smmol，MW%s', (n, weight) => {
  const a = mass(massFromAmount(n, mw(weight), 'mg'));
  const b = mass(massFromAmount(n, mw(weight), 'g'));
  near(mass(convertMass(a, 'g')).value, b.value);
  near(amount(amountFromMass(a, mw(weight))), n);
  near(amount(amountFromMass(b, mw(weight))), n);
});
test('正反向冻结输入不修改，包括非法输入', () => {
  for (const value of [101.19, 0, NaN]) {
    const weight = Object.freeze(mw(value));
    const quantity = Object.freeze({ value: 0.151785, unit: 'g' });
    const before = structuredClone({ weight, quantity });
    massFromAmount(1.5, weight, 'mg'); amountFromMass(quantity, weight);
    expect({ weight, quantity }).toStrictEqual(before);
  }
});
