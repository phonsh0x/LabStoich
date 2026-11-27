import { expect, test } from 'vitest';
import { amountFromEquivalents, calculateAmounts } from '../../src/calculator/calculate-amounts';

test.each([[0.5, 1, 1.05, 0.525], [0.6, 1.2, 2.5, 1.25], [0.5, 1, 0.1, 0.05], [0, 2, 3, 0]])('独立eq入口：%s mmol / %s eq * %s eq', (n, baseEq, eq, expected) => {
  const r = amountFromEquivalents(n, baseEq, eq);
  expect(r.status).toBe('success');
  if (r.status === 'success') { expect(r.amount.unit).toBe('mmol'); expect(r.amount.value).toBeCloseTo(expected, 14); }
});

test.each([
  [null, 1, 1, 'baseAmountMmol', 'required'], [-1, 1, 1, 'baseAmountMmol', 'out-of-range'],
  [NaN, 1, 1, 'baseAmountMmol', 'not-finite'], [Infinity, 1, 1, 'baseAmountMmol', 'not-finite'],
  [1, 0, 1, 'baseEquivalents', 'out-of-range'], [1, -1, 1, 'baseEquivalents', 'out-of-range'],
  [1, null, 1, 'baseEquivalents', 'required'], [1, Infinity, 1, 'baseEquivalents', 'not-finite'],
  [1, 1, 0, 'equivalents', 'out-of-range'], [1, 1, '1.05', 'equivalents', 'invalid-type'],
  [1, 1, -Infinity, 'equivalents', 'not-finite'], [1, 1, undefined, 'equivalents', 'required'],
] as const)('非法输入保持正式错误路径：%s/%s*%s', (n, baseEq, eq, path, code) => {
  const r = amountFromEquivalents(n, baseEq, eq);
  expect(r.status).toBe('error');
  if (r.status === 'error') {
    expect(r.errors[0]).toMatchObject({ path, code, reagentId: null });
    expect('amount' in r).toBe(false);
  }
});

test('独立入口保留内核极值抵消、非零下溢与溢出策略', () => {
  for (const value of [Number.MAX_VALUE, Number.MIN_VALUE]) {
    expect(amountFromEquivalents(value, value, value)).toEqual({ status: 'success', amount: { value, unit: 'mmol' } });
  }
  for (const [n, baseEq, eq, code] of [[Number.MAX_VALUE, 1, 2, 'numeric-overflow'], [Number.MIN_VALUE, 2, 1, 'numeric-underflow']] as const) {
    const r = amountFromEquivalents(n, baseEq, eq);
    expect(r.status).toBe('error');
    if (r.status === 'error') expect(r.errors[0]).toMatchObject({ code, field: 'amountMmol', path: 'amount.value' });
  }
});

test('旧完整接口继续拒绝缺MW/纯度，不因窄入口放松验证', () => {
  const input = { baseReagentId: 'b', baseMassMg: 100, reagents: [{ id: 'b', equivalents: 1, averageMolarMass: { kind: 'average', unit: 'g/mol', value: null }, purityFraction: null, densityGPerMl: null }] };
  const before = structuredClone(input);
  const r = calculateAmounts(input, 0.5);
  expect(r.status).toBe('error');
  if (r.status === 'error') expect(r.errors.map(e => e.field)).toEqual(['averageMolarMass', 'purityFraction']);
  expect(input).toStrictEqual(before);
});
