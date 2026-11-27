import { expect, expectTypeOf, test } from 'vitest';
import { volumeFromMass, massFromVolume } from '../../src/calculator/density';
import type { CalculationResult, MassConversionResult, VolumeConversionResult, VolumeQuantity, VolumeUnit, MassQuantity } from '../../src/calculator/types';

const q = (value: number, unit: string) => ({ value, unit });
function volume(result: VolumeConversionResult) {
  if (result.status !== 'success') throw new Error(JSON.stringify(result));
  return result.volume;
}
function mass(result: MassConversionResult) {
  if (result.status !== 'success') throw new Error(JSON.stringify(result));
  return result.mass;
}
function near(actual: number, expected: number) {
  expect(Number.isFinite(actual)).toBe(true);
  if (expected > 0) expect(actual).toBeGreaterThan(0);
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE, Math.abs(expected) * Number.EPSILON * 5));
}
function errors(result: VolumeConversionResult | MassConversionResult) {
  if (result.status !== 'error') throw new Error('预期错误');
  expect(result.errors.length).toBeGreaterThan(0);
  expect(Object.keys(result)).toEqual(['status', 'errors']);
  return result.errors;
}

test.each([
  [72.6, 'mg', 'uL', 100], [72.6, 'mg', 'mL', 0.1],
  [0.363, 'g', 'uL', 500], [0.363, 'g', 'mL', 0.5],
] as const)('质量%s%s→%s（A/C及四种方向）', (v, unit, target, expected) => {
  const result = volume(volumeFromMass(q(v, unit), 0.726, target));
  expect(result.unit).toBe(target); near(result.value, expected);
});
test.each([
  [250, 'uL', 'mg', 181.5], [250, 'uL', 'g', 0.1815],
  [0.25, 'mL', 'mg', 181.5], [0.25, 'mL', 'g', 0.1815],
] as const)('体积%s%s→%s（B及四种方向）', (v, unit, target, expected) => {
  const result = mass(massFromVolume(q(v, unit), 0.726, target));
  expect(result.unit).toBe(target); near(result.value, expected);
});
test('D：0.5mL、1.2g/mL得0.6g', () => near(mass(massFromVolume(q(0.5, 'mL'), 1.2, 'g')).value, 0.6));

test.each([null, undefined, 0, -1, NaN, Infinity, -Infinity, '0.726', '', { value: 1, unit: 'g/mL' }])('密度拒绝缺失/非法值 %j，不补1', d => {
  for (const r of [volumeFromMass(q(0, 'mg'), d, 'uL'), massFromVolume(q(0, 'uL'), d, 'mg')]) {
    expect(errors(r)[0]).toEqual({ code: d == null ? 'required' : typeof d !== 'number' ? 'invalid-type' : !Number.isFinite(d) ? 'not-finite' : 'out-of-range', field: 'densityGPerMl', path: 'densityGPerMl', reagentId: null });
  }
});
test.each([NaN, Infinity, -Infinity, -1, null, undefined, '1'])('拒绝非法质量/体积数值 %j', value => {
  expect(errors(volumeFromMass({ value, unit: 'mg' }, 1, 'uL'))[0]?.path).toBe('mass.value');
  expect(errors(massFromVolume({ value, unit: 'uL' }, 1, 'mg'))[0]?.path).toBe('volume.value');
});
test.each([null, undefined, '', [], 1, {}, { unit: 'uL' }, { value: 1 }, { value: 1, unit: 'uL', extra: true }, Object.create({ value: 1, unit: 'uL' })])('体积形状/自身字段严格验证 %j', v => {
  errors(massFromVolume(v, 1, 'mg'));
});
test('单位必须明确，µL仅显示用；错误按源→密度→目标顺序', () => {
  for (const unit of ['µL', 'L', 'ml', '', 1, null, undefined]) {
    expect(errors(massFromVolume(q(1, unit as string), 1, 'mg'))[0]?.path).toBe('volume.unit');
    expect(errors(volumeFromMass(q(1, 'mg'), 1, unit))[0]?.path).toBe('targetUnit');
  }
  expect(errors(volumeFromMass(q(1, 'kg'), 1, 'uL'))[0]?.code).toBe('invalid-unit');
  expect(errors(massFromVolume(q(1, 'uL'), 1, 'kg'))[0]?.field).toBe('targetMassUnit');
  const e = errors(massFromVolume(q(-1, 'L'), 0, null));
  expect(e.map(x => x.path)).toEqual(['volume.value', 'volume.unit', 'densityGPerMl', 'targetUnit']);
});
test('合法零量不跳过密度验证，正子正常值允许', () => {
  expect(volume(volumeFromMass(q(0, 'g'), 1, 'mL')).value).toBe(0);
  expect(mass(massFromVolume(q(0, 'mL'), 1, 'g')).value).toBe(0);
  expect(volume(volumeFromMass(q(Number.MIN_VALUE, 'mg'), 1, 'uL')).value).toBe(Number.MIN_VALUE);
  expect(mass(massFromVolume(q(Number.MIN_VALUE, 'uL'), 1, 'mg')).value).toBe(Number.MIN_VALUE);
});
test('极值直接请求目标单位，避免中间单位和乘除溢出/下溢', () => {
  near(volume(volumeFromMass(q(Number.MAX_VALUE, 'g'), 1000, 'uL')).value, Number.MAX_VALUE);
  near(volume(volumeFromMass(q(Number.MIN_VALUE, 'mg'), Number.MIN_VALUE, 'mL')).value, 0.001);
  near(mass(massFromVolume(q(Number.MAX_VALUE, 'uL'), 512, 'g')).value, Number.MAX_VALUE * (512 / 1000));
  near(mass(massFromVolume(q(Number.MIN_VALUE, 'uL'), 1000, 'g')).value, Number.MIN_VALUE);
});
test('真实超范围与非零舍入0使用共享错误、定位输出', () => {
  for (const [r, code, field, path] of [
    [volumeFromMass(q(Number.MAX_VALUE, 'g'), 0.5, 'mL'), 'numeric-overflow', 'volumeValue', 'volume.value'],
    [volumeFromMass(q(Number.MIN_VALUE, 'mg'), Number.MAX_VALUE, 'uL'), 'numeric-underflow', 'volumeValue', 'volume.value'],
    [massFromVolume(q(Number.MAX_VALUE, 'mL'), 2, 'g'), 'numeric-overflow', 'massValue', 'mass.value'],
    [massFromVolume(q(Number.MIN_VALUE, 'uL'), Number.MIN_VALUE, 'g'), 'numeric-underflow', 'massValue', 'mass.value'],
  ] as const) expect(errors(r)[0]).toMatchObject({ code, field, path, reagentId: null });
});
test.each(['mg', 'g'] as const)('mg/g与uL/mL往返及冻结输入 %s', unit => {
  const source: MassQuantity = Object.freeze({ value: 0.123456, unit });
  const before = structuredClone(source);
  for (const target of ['uL', 'mL'] as const) {
    const v: VolumeQuantity = Object.freeze(volume(volumeFromMass(source, 0.726, target)));
    const clone = structuredClone(v);
    near(mass(massFromVolume(v, 0.726, unit)).value, source.value);
    expect(v).toStrictEqual(clone);
  }
  expect(source).toStrictEqual(before);
  const a = volume(volumeFromMass(source, 0.726, 'uL')).value;
  const b = volume(volumeFromMass(source, 0.726, 'mL')).value;
  near(a, b * 1000);
});
test('体积单位及结果错误类型兼容原契约', () => {
  expectTypeOf<VolumeQuantity['unit']>().toEqualTypeOf<VolumeUnit>();
  expectTypeOf<Extract<VolumeConversionResult, { status: 'error' }>>().toEqualTypeOf<Extract<CalculationResult, { status: 'error' }>>();
  expectTypeOf<ReturnType<typeof massFromVolume>>().toEqualTypeOf<MassConversionResult>();
});
