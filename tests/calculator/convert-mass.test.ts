import { expect, expectTypeOf, test } from 'vitest';
import { convertMass } from '../../src/calculator/convert-mass';
import type { CalculationResult, MassConversionResult } from '../../src/calculator/types';

function success(result: MassConversionResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期成功');
  return result.mass;
}
function errors(mass: unknown, ...targets: readonly unknown[]) {
  const result = convertMass(mass, targets.length === 0 ? 'mg' : targets[0]);
  expect(result.status).toBe('error');
  if (result.status !== 'error') throw new Error('预期失败');
  return result.errors;
}
test.each([
  [100, 'mg', 'g', 0.1], [0.1, 'g', 'mg', 100],
  [151.785, 'mg', 'g', 0.151785], [0.151785, 'g', 'mg', 151.785],
  [0.01, 'mg', 'g', 0.00001], [0.001, 'g', 'mg', 1],
] as const)('%s %s→%s', (value, unit, target, expected) => {
  const result = success(convertMass({ value, unit }, target));
  expect(result.unit).toBe(target);
  expect(result.value).toBeCloseTo(expected, 12);
});
test.each(['mg', 'g'] as const)('%s同单位恒等且0合法', unit => {
  for (const value of [0, Number.MIN_VALUE, Number.MAX_VALUE, 1.2345678901234567]) {
    expect(success(convertMass({ value, unit }, unit))).toEqual({ value, unit });
  }
  expect(success(convertMass({ value: 0, unit }, unit === 'mg' ? 'g' : 'mg')).value).toBe(0);
});
test('合法极大有限质量不被任意阈值限制', () => {
  const a = success(convertMass({ value: Number.MAX_VALUE, unit: 'mg' }, 'g'));
  expect(a.value).toBeCloseTo(Number.MAX_VALUE / 1000, -290);
  const b = success(convertMass({ value: 2 ** 1014, unit: 'g' }, 'mg'));
  expect(Number.isFinite(b.value)).toBe(true);
  expect(b.value / (2 ** 1014 * 1000)).toBeCloseTo(1, 15);
});
test('超出有限范围报overflow且无成功值', () => {
  for (const value of [Number.MAX_VALUE, 2 ** 1015]) {
    expect(errors({ value, unit: 'g' })).toEqual([
      { code: 'numeric-overflow', field: 'massValue', path: 'mass.value', reagentId: null },
    ]);
  }
});
test('非零舍入0报underflow，子正常中点按偶数舍入', () => {
  for (const value of [Number.MIN_VALUE, 500 * Number.MIN_VALUE]) {
    expect(errors({ value, unit: 'mg' }, 'g')[0]?.code).toBe('numeric-underflow');
  }
  for (const [multiple, expected] of [[501, 1], [1000, 1], [1500, 2], [2500, 2]]) {
    expect(success(convertMass({ value: multiple! * Number.MIN_VALUE, unit: 'mg' }, 'g')).value).toBe(expected! * Number.MIN_VALUE);
  }
  expect(success(convertMass({ value: Number.MIN_VALUE, unit: 'g' }, 'mg')).value).toBe(1000 * Number.MIN_VALUE);
});
test.each([NaN, Infinity, -Infinity])('拒绝非有限质量%s', value => {
  expect(errors({ value, unit: 'mg' })[0]).toMatchObject({ code: 'not-finite', field: 'massValue', path: 'mass.value' });
});
test.each([-1, -Number.MIN_VALUE])('拒绝负质量%s', value => {
  expect(errors({ value, unit: 'mg' })[0]?.code).toBe('out-of-range');
});
test.each(['1', '', true, {}, []])('质量%s不得强制转换', value => {
  expect(errors({ value, unit: 'mg' })[0]?.code).toBe('invalid-type');
});
test.each([null, undefined])('缺失质量%s不补0', value => {
  expect(errors({ value, unit: 'mg' })[0]?.code).toBe('required');
});
test.each(['kg', 'mmol', 'MG', 'G', ''])('拒绝源/目标非法单位%s', unit => {
  expect(errors({ value: 1, unit })[0]).toMatchObject({ code: 'invalid-unit', field: 'massUnit', path: 'mass.unit' });
  expect(errors({ value: 1, unit: 'g' }, unit)[0]).toMatchObject({ code: 'invalid-unit', field: 'targetMassUnit', path: 'targetUnit' });
});
test.each([null, undefined, 1, {}])('源/目标单位错误类型或缺失%j', unit => {
  const code = unit == null ? 'required' : 'invalid-type';
  expect(errors({ value: 1, unit })[0]?.code).toBe(code);
  expect(errors({ value: 1, unit: 'mg' }, unit)[0]?.code).toBe(code);
});
test.each([null, undefined, [], '', 1])('错误mass对象%j返回可定位错误', mass => {
  expect(errors(mass)[0]).toMatchObject({ field: 'input', path: 'mass' });
});
test('拒绝缺字段、继承字段和额外MW字段', () => {
  expect(errors({}) .map(e => e.path)).toEqual(['mass.value', 'mass.unit']);
  const inherited: unknown = Object.create({ value: 1, unit: 'g' });
  expect(errors(inherited).map(e => e.code)).toEqual(['required', 'required']);
  expect(errors({ value: 1, unit: 'mg', mw: 200 })[0]).toMatchObject({ code: 'unexpected-field', path: 'mass.mw' });
});
test.each([0.001, 0.1, 1.2345678901234567, 151.785, 1e-200, 1e200])('往返误差按相对容差检查%s', value => {
  for (const unit of ['mg', 'g'] as const) {
    const other = success(convertMass({ value, unit }, unit === 'mg' ? 'g' : 'mg'));
    const back = success(convertMass(other, unit));
    expect(Math.abs(back.value - value)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE, Math.abs(value) * (2 * Number.EPSILON)));
  }
});
test('冻结输入在成功/失败时均不变，结果携带单位，失败类型与现有模型一致', () => {
  for (const value of [1.2345678901234567, NaN, -1]) {
    const mass = Object.freeze({ value, unit: 'mg' });
    const before = structuredClone(mass);
    convertMass(mass, 'g');
    expect(mass).toStrictEqual(before);
  }
  expectTypeOf<Extract<MassConversionResult, { status: 'error' }>>()
    .toEqualTypeOf<Extract<CalculationResult, { status: 'error' }>>();
});
