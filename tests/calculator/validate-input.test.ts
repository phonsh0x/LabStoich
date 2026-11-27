import { expect, expectTypeOf, test } from 'vitest';
import type { CalculationInput, CalculationResult, CalculationValidationResult } from '../../src/calculator/types';
import { validateCalculationInput } from '../../src/calculator/validate-input';

// 数值仅为虚构验证样例，不对应化学品或真实库存。
function validInput(): CalculationInput {
  return {
    baseReagentId: 'row-a', baseMassMg: 100,
    reagents: [{
      id: 'row-a', equivalents: 1,
      averageMolarMass: { kind: 'average', value: 100, unit: 'g/mol' },
      purityFraction: 1, densityGPerMl: null,
    }],
  };
}
function rowInput(patch: Record<string, unknown>) {
  return { ...validInput(), reagents: [{ ...validInput().reagents[0], ...patch }] };
}
function massInput(patch: Record<string, unknown>) {
  return rowInput({ averageMolarMass: { kind: 'average', value: 100, unit: 'g/mol', ...patch } });
}
function errorsOf(input: unknown) {
  const result = validateCalculationInput(input);
  expect(result.status).toBe('error');
  if (result.status !== 'error') throw new Error('预期验证失败');
  return result.errors;
}

test('成功返回原输入，失败复用已有计算错误类型，不伪造计算结果', () => {
  const input = validInput();
  const result = validateCalculationInput(input);
  expect(result).toEqual({ status: 'success', input });
  if (result.status !== 'success') throw new Error('预期验证通过');
  expect(result.input).toBe(input);
  expectTypeOf(result.input).toEqualTypeOf<CalculationInput>();
  expectTypeOf<Extract<CalculationValidationResult, { status: 'error' }>>()
    .toEqualTypeOf<Extract<CalculationResult, { status: 'error' }>>();
});

test.each([1.05, 1.1, 0.1, 2.5])('接受eq正小数 %s，不强制基准eq=1', equivalents => {
  expect(validateCalculationInput(rowInput({ equivalents })).status).toBe('success');
});
test.each([0, -0])('质量%s合法，密度显式null合法', baseMassMg => {
  expect(validateCalculationInput({ ...validInput(), baseMassMg }).status).toBe('success');
});
test('不添加任意数量级阈值，不提前用公式预测溢出', () => {
  const input = rowInput({
    equivalents: Number.MAX_VALUE,
    averageMolarMass: { kind: 'average', value: Number.MIN_VALUE, unit: 'g/mol' },
    purityFraction: Number.MIN_VALUE, densityGPerMl: Number.MIN_VALUE,
  });
  expect(validateCalculationInput({ ...input, baseMassMg: Number.MAX_VALUE }).status).toBe('success');
});

const numericFields = ['baseMassMg', 'equivalents', 'averageMolarMass', 'purityFraction', 'densityGPerMl'] as const;
for (const field of numericFields) {
  function candidate(value: unknown) {
    return field === 'baseMassMg' ? { ...validInput(), baseMassMg: value }
      : field === 'averageMolarMass' ? massInput({ value }) : rowInput({ [field]: value });
  }
  const path = field === 'baseMassMg' ? field : `reagents[0].${field}${field === 'averageMolarMass' ? '.value' : ''}`;
  const reagentId = field === 'baseMassMg' ? null : 'row-a';
  test.each([Number.NaN, Infinity, -Infinity])(`${field}拒绝非有限值 %s`, value => {
    expect(errorsOf(candidate(value))).toEqual([{ code: 'not-finite', field, reagentId, path }]);
  });
  test.each(['1', '', 'abc', true, {}, []])(`${field}不强制转换错误类型 %j`, value => {
    expect(errorsOf(candidate(value))).toEqual([{ code: 'invalid-type', field, reagentId, path }]);
  });
  test(`${field}拒绝负值`, () => {
    expect(errorsOf(candidate(-1))).toEqual([{ code: 'out-of-range', field, reagentId, path }]);
  });
  if (field !== 'baseMassMg') {
    test(`${field}拒绝零`, () => {
      expect(errorsOf(candidate(0))).toEqual([{ code: 'out-of-range', field, reagentId, path }]);
    });
  }
  test(`${field}缺失不补0；必填null与可选密度null有区别`, () => {
    expect(errorsOf(candidate(undefined))).toEqual([{ code: 'required', field, reagentId, path }]);
    if (field === 'densityGPerMl') expect(validateCalculationInput(candidate(null)).status).toBe('success');
    else expect(errorsOf(candidate(null))).toEqual([{ code: 'required', field, reagentId, path }]);
  });
}
test('纯度超过1非法，正密度与纯度边界合法', () => {
  expect(errorsOf(rowInput({ purityFraction: 1.01 }))[0]?.code).toBe('out-of-range');
  expect(validateCalculationInput(rowInput({ purityFraction: 1, densityGPerMl: 1 })).status).toBe('success');
});

test.each([null, undefined, '', 'text', 0, [], false])('空或错误根输入%j不会抛异常或变成成功', input => {
  expect(errorsOf(input)).toEqual([{
    code: input == null ? 'required' : 'invalid-type', field: 'input', reagentId: null, path: 'input',
  }]);
});
test('空对象精确报告全部自身必填字段', () => {
  expect(errorsOf({})).toEqual(['baseReagentId', 'baseMassMg', 'reagents'].map(field => ({
    code: 'required', field, reagentId: null, path: field,
  })));
});
test.each(['baseReagentId', 'baseMassMg', 'reagents'])('拒绝根字段实际缺失：%s', key => {
  const input: Record<string, unknown> = { ...validInput() };
  delete input[key];
  expect(errorsOf(input)[0]).toMatchObject({ code: 'required', field: key, path: key });
});
test('不能用继承属性补齐必填字段', () => {
  const input: unknown = Object.create(validInput());
  expect(errorsOf(input)).toHaveLength(3);
});
test.each([null, undefined, {}, 'rows'])('拒绝非数组reagents %j', reagents => {
  expect(errorsOf({ ...validInput(), reagents })[0]).toMatchObject({
    code: reagents == null ? 'required' : 'invalid-type', field: 'reagents', path: 'reagents',
  });
});
test('空行集明确报错，不追加无意义基准关联错误', () => {
  expect(errorsOf({ ...validInput(), reagents: [] })).toEqual([
    { code: 'empty-reagents', field: 'reagents', reagentId: null, path: 'reagents' },
  ]);
});
test('稀疏数组和非对象行有下标定位', () => {
  for (const reagents of [new Array<unknown>(1), [null], [1], [[]]]) {
    expect(errorsOf({ ...validInput(), reagents })[0]).toEqual({
      code: 'invalid-type', field: 'reagents', reagentId: null, path: 'reagents[0]',
    });
  }
});
test.each(['id', 'equivalents', 'averageMolarMass', 'purityFraction', 'densityGPerMl'])('行必填字段%s实际缺失', key => {
  const row: Record<string, unknown> = { ...validInput().reagents[0] };
  delete row[key];
  expect(errorsOf({ ...validInput(), reagents: [row] })).toContainEqual({
    code: 'required', field: key, reagentId: key === 'id' ? null : 'row-a', path: `reagents[0].${key}`,
  });
});
test.each([null, undefined, '', '   ', 1, {}, []])('ID %j非法且不分配替代ID', id => {
  expect(errorsOf(rowInput({ id }))[0]).toEqual({
    code: id == null || (typeof id === 'string' && !id.trim()) ? 'required' : 'invalid-type',
    field: 'id', reagentId: null, path: 'reagents[0].id',
  });
});
test('ID不强制UUID/ASCII，不trim，区分大小写', () => {
  const row = validInput().reagents[0];
  expect(validateCalculationInput({ ...validInput(), baseReagentId: ' 行 α ', reagents: [{ ...row, id: ' 行 α ' }] }).status).toBe('success');
  expect(validateCalculationInput({ ...validInput(), reagents: [row, { ...row, id: 'ROW-A' }] }).status).toBe('success');
  expect(errorsOf({ ...validInput(), baseReagentId: 'ROW-A' })).toEqual([
    { code: 'base-not-found', field: 'baseReagentId', reagentId: null, path: 'baseReagentId' },
  ]);
});
test.each([null, '', ' ', 1])('基准ID %j非法', baseReagentId => {
  expect(errorsOf({ ...validInput(), baseReagentId })[0]).toMatchObject({ field: 'baseReagentId', path: 'baseReagentId' });
});
test('重复ID定位后出现行，某一行非法不污染其他行', () => {
  const row = validInput().reagents[0];
  const input = { ...validInput(), reagents: [row, { ...row, equivalents: -1 }] };
  expect(errorsOf(input)).toEqual([
    { code: 'duplicate-reagent-id', field: 'id', reagentId: 'row-a', path: 'reagents[1].id' },
    { code: 'out-of-range', field: 'equivalents', reagentId: 'row-a', path: 'reagents[1].equivalents' },
  ]);
});
test.each(['Da', 'mg/mol', 'g', '', 'G/MOL'])('拒绝非法平均摩尔质量单位%s', unit => {
  expect(errorsOf(massInput({ unit }))).toEqual([
    { code: 'invalid-unit', field: 'averageMolarMass', reagentId: 'row-a', path: 'reagents[0].averageMolarMass.unit' },
  ]);
});
test('拒绝精确质量混入，缺失kind/unit可定位', () => {
  expect(errorsOf(massInput({ kind: 'monoisotopic' }))[0]?.code).toBe('invalid-mass-kind');
  for (const key of ['kind', 'unit']) {
    const mass: Record<string, unknown> = { kind: 'average', value: 100, unit: 'g/mol' };
    delete mass[key];
    expect(errorsOf(rowInput({ averageMolarMass: mass }))[0]).toMatchObject({ code: 'required', path: `reagents[0].averageMolarMass.${key}` });
  }
});
test.each([null, undefined, 100, '100', []])('平均摩尔质量容器%j不可被隐式修正', averageMolarMass => {
  expect(errorsOf(rowInput({ averageMolarMass }))[0]).toMatchObject({
    code: averageMolarMass == null ? 'required' : 'invalid-type', path: 'reagents[0].averageMolarMass',
  });
});
test('拒绝额外单位/编辑层字段和嵌套未知键，不丢弃后当作合法', () => {
  expect(errorsOf({ ...validInput(), unit: 'g' })[0]).toMatchObject({ code: 'unexpected-field', path: 'unit' });
  expect(errorsOf(rowInput({ unit: 'mmol' }))[0]).toMatchObject({ code: 'unexpected-field', path: 'reagents[0].unit' });
  expect(errorsOf(massInput({ source: 'unmapped' }))[0]).toMatchObject({ code: 'unexpected-field', path: 'reagents[0].averageMolarMass.source' });
  expect(errorsOf({ baseReagentId: null, baseMass: { value: '', unit: 'mg' }, reagents: [] })[0]).toMatchObject({ code: 'unexpected-field', path: 'baseMass' });
});
test('多个错误按文档顺序稳定聚合', () => {
  const input = {
    ...validInput(), z: true, a: true, baseMassMg: -1, baseReagentId: 'missing',
    reagents: [{ ...validInput().reagents[0], equivalents: 0, purityFraction: 2 }],
  };
  expect(errorsOf(input).map(e => [e.path, e.code])).toEqual([
    ['a', 'unexpected-field'], ['z', 'unexpected-field'], ['baseMassMg', 'out-of-range'],
    ['reagents[0].equivalents', 'out-of-range'], ['reagents[0].purityFraction', 'out-of-range'],
    ['baseReagentId', 'base-not-found'],
  ]);
});
test('合法与非法冻结输入均不被修改或静默补默认值', () => {
  for (const input of [validInput(), rowInput({ equivalents: '1.05', purityFraction: null })]) {
    const before = structuredClone(input);
    for (const row of input.reagents) {
      Object.freeze(row?.averageMolarMass);
      Object.freeze(row);
    }
    Object.freeze(input.reagents);
    Object.freeze(input);
    validateCalculationInput(input);
    expect(input).toStrictEqual(before);
  }
});


test('不忽略不可枚举的额外单位声明', () => {
  const input = validInput();
  Object.defineProperty(input, 'unit', { value: 'g', enumerable: false });
  expect(errorsOf(input)).toEqual([
    { code: 'unexpected-field', field: 'input', reagentId: null, path: 'unit' },
  ]);
});
test('质量种类和单位的非字符串值按类型错误定位', () => {
  for (const key of ['kind', 'unit']) {
    expect(errorsOf(massInput({ [key]: 1 }))).toEqual([
      { code: 'invalid-type', field: 'averageMolarMass', reagentId: 'row-a', path: `reagents[0].averageMolarMass.${key}` },
    ]);
  }
});
