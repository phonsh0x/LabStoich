import { expect, test } from 'vitest';
import type { AmountCalculationResult, CalculationInput } from '../../src/calculator/types';
import { calculateAmounts } from '../../src/calculator/calculate-amounts';
import { validateCalculationInput } from '../../src/calculator/validate-input';

function input(eqs = [1, 1.05, 1.1, 0.1, 2.5], baseReagentId = 'r0'): CalculationInput {
  return {
    baseReagentId, baseMassMg: 100,
    reagents: eqs.map((equivalents, i) => ({
      id: `r${i}`, equivalents, averageMolarMass: { kind: 'average', value: 100, unit: 'g/mol' },
      purityFraction: 1, densityGPerMl: null,
    })),
  };
}
function success(result: AmountCalculationResult) {
  expect(result.status).toBe('success');
  if (result.status !== 'success') throw new Error('预期成功');
  return result;
}
function errors(result: AmountCalculationResult) {
  expect(result.status).toBe('error');
  if (result.status !== 'error') throw new Error('预期失败');
  return result.errors;
}

test('1eq基准与多行小数按ID/输入顺序返回；无伪造质量/体积', () => {
  const result = success(calculateAmounts(input(), 0.5));
  const expected = [0.5, 0.525, 0.550, 0.05, 1.25];
  result.reagents.forEach((row, i) => {
    expect(row.id).toBe(`r${i}`);
    expect(row.amountMmol).toBeCloseTo(expected[i]!, 14);
    expect(Object.keys(row)).toEqual(['id', 'amountMmol']);
  });
  expect(result.baseReagentId).toBe('r0');
});
test('非1eq基准：0.6mmol/1.2eq与2.5eq得到1.25mmol', () => {
  const result = success(calculateAmounts(input([1.2, 2.5]), 0.6));
  expect(result.reagents[1]?.amountMmol).toBeCloseTo(1.25, 14);
  expect(result.reagents[0].amountMmol).toBe(0.6); // 同一基准必须精确保留输入。
});
test('切换基准只按选中ID和显式基准mmol计算', () => {
  const result = success(calculateAmounts(input([1, 2, 4], 'r1'), 0.6));
  expect(result.reagents.map(r => r.id)).toEqual(['r0', 'r1', 'r2']);
  [0.3, 0.6, 1.2].forEach((n, i) => expect(result.reagents[i]?.amountMmol).toBeCloseTo(n, 14));
  expect(result.reagents[1]?.amountMmol).toBe(0.6);
});
test('普通二进制近似误差不被当成数值失败，也不做显示舍入', () => {
  const result = success(calculateAmounts(input([1, 0.1]), 0.1));
  expect(result.reagents[1]?.amountMmol).toBeCloseTo(0.01, 15);
  expect(result.reagents[1]?.amountMmol).not.toBe(0);
});
test('0mmol合法且所有结果0，即使比例单独计算会溢出', () => {
  const result = success(calculateAmounts(input([Number.MIN_VALUE, Number.MAX_VALUE]), 0));
  expect(result.reagents.every(r => r.amountMmol === 0)).toBe(true);
});
test.each([
  [Number.MAX_VALUE, 2, 4, Number.MAX_VALUE / 2],
  [Number.MIN_VALUE, 0.5, 0.25, 2 * Number.MIN_VALUE],
  [Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE, Number.MAX_VALUE],
  [Number.MIN_VALUE, Number.MIN_VALUE, Number.MIN_VALUE, Number.MIN_VALUE],
  [1, Number.MIN_VALUE, 1, Number.MIN_VALUE],
  [Number.MAX_VALUE, 1, 1 + Number.EPSILON, Number.MAX_VALUE / (1 + Number.EPSILON)],
])('可表示极值/抵消：n=%s eq=%s baseEq=%s', (n, eq, baseEq, expected) => {
  const value = success(calculateAmounts(input([baseEq, eq]), n)).reagents[1]!.amountMmol;
  expect(Number.isFinite(value)).toBe(true);
  expect(value).toBeGreaterThan(0);
  // 子正常数用绝对最小步长，正常数用相对误差；不以toBeCloseTo的固定小数位掩盖下溢。
  expect(Math.abs(value - expected)).toBeLessThanOrEqual(Math.max(Number.MIN_VALUE, Math.abs(expected) * (2 * Number.EPSILON)));
});
test.each([
  [Number.MAX_VALUE, 2, 1],
  [1, Number.MAX_VALUE, Number.MIN_VALUE],
  [Number.MAX_VALUE, 1 + Number.EPSILON, 1],
])('超出有限范围返回行级溢出错误：%s %s %s', (n, eq, baseEq) => {
  expect(errors(calculateAmounts(input([baseEq, eq]), n))).toEqual([
    { code: 'numeric-overflow', field: 'amountMmol', reagentId: 'r1', path: 'reagents[1].amountMmol' },
  ]);
});
test.each([
  [Number.MIN_VALUE, 1, 2],
  [Number.MIN_VALUE, Number.MIN_VALUE, Number.MAX_VALUE],
])('非零结果舍入0必须报下溢：%s %s %s', (n, eq, baseEq) => {
  expect(errors(calculateAmounts(input([baseEq, eq]), n))[0]).toEqual({
    code: 'numeric-underflow', field: 'amountMmol', reagentId: 'r1', path: 'reagents[1].amountMmol',
  });
});
test.each([[1, 1.5, 1], [3, 1, 2]])('子正常数采用最近偶数舍入：%s*MIN *%s/2', (multiple, eq, expectedMultiple) => {
  const result = success(calculateAmounts(input([2, eq]), multiple * Number.MIN_VALUE));
  expect(result.reagents[1]?.amountMmol).toBe(expectedMultiple * Number.MIN_VALUE);
});
test.each([NaN, Infinity, -Infinity, -1, null, undefined, '0.5', {}])('非法基准mmol %s定位独立参数', n => {
  expect(errors(calculateAmounts(input(), n))[0]).toMatchObject({ field: 'baseAmountMmol', reagentId: null, path: 'baseAmountMmol' });
});
test.each([null, 'missing', ''])('非法/缺失基准ID %s原样复用验证错误', baseReagentId => {
  const candidate = { ...input(), baseReagentId };
  const validation = validateCalculationInput(candidate);
  expect(validation.status).toBe('error');
  if (validation.status === 'error') expect(calculateAmounts(candidate, 1)).toEqual(validation);
});
test.each([0, -1, NaN, Infinity, -Infinity])('非法eq=%s（含除零）先验证，不执行算术', eq => {
  const candidate = input([eq, 1]);
  expect(calculateAmounts(candidate, 1)).toEqual(validateCalculationInput(candidate));
});
test('无试剂/缺字段/非法类型不崩溃；验证错误先于基准量错误', () => {
  for (const value of [null, {}, { ...input(), reagents: [] }]) {
    expect(calculateAmounts(value, 1)).toEqual(validateCalculationInput(value));
  }
  const result = errors(calculateAmounts(null, NaN));
  expect(result.map(e => e.field)).toEqual(['input', 'baseAmountMmol']);
});
test('聚合多个数值错误且不泄露部分计算值', () => {
  const result = calculateAmounts(input([1, 2, 3]), Number.MAX_VALUE);
  expect(errors(result).map(e => [e.code, e.reagentId, e.path])).toEqual([
    ['numeric-overflow', 'r1', 'reagents[1].amountMmol'],
    ['numeric-overflow', 'r2', 'reagents[2].amountMmol'],
  ]);
  expect('reagents' in result).toBe(false);
});
test('冻结输入不修改；不使用质量/MW/纯度/密度推算基准mmol', () => {
  const source = input();
  const before = structuredClone(source);
  source.reagents.forEach(row => { Object.freeze(row.averageMolarMass); Object.freeze(row); });
  Object.freeze(source.reagents); Object.freeze(source);
  const a = success(calculateAmounts(source, 0.5));
  const altered = { ...before, baseMassMg: 0, reagents: before.reagents.map(row => ({ ...row, averageMolarMass: { ...row.averageMolarMass, value: 1 }, purityFraction: 0.5, densityGPerMl: 1 })) };
  expect(success(calculateAmounts(altered, 0.5))).toEqual(a);
  expect(source).toEqual(before);
});
