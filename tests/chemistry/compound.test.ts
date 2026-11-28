import { expect, expectTypeOf, test } from 'vitest';
import { validateCompound } from '../../src/chemistry/validation';
import type { Compound, CompoundDataField, CompoundValidationResult, MonoisotopicMass } from '../../src/chemistry/types';
import type { AverageMolarMass } from '../../src/calculator/types';

// 仅结构测试：名称/来源/物性是虚构声明；CAS只作校验位字符串，不关联实际化学品。
const allFields = ['preferredName', 'nameZh', 'nameEn', 'abbreviation', 'aliases', 'cas', 'molecularFormula', 'averageMolarMass', 'monoisotopicMass', 'chemicalForm', 'catalogCategories'] as const;
function fixture(): Compound {
  return {
    compoundId: 'fixture-1', preferredName: '虚构身份记录', aliases: [],
    chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'user-input',
    dataSources: [{ sourceId: 'entry-1', kind: 'user-input', reference: '虚构手录记录：录入者A/条目1', fields: allFields }],
  };
}
function success(result: CompoundValidationResult) {
  if (result.status !== 'success') throw new Error(JSON.stringify(result));
  return result.compound;
}
function failure(input: unknown) {
  const result = validateCompound(input);
  if (result.status !== 'error') throw new Error('预期失败');
  expect(result.errors.length).toBeGreaterThan(0);
  expect(Object.keys(result)).toEqual(['status', 'errors']);
  return result.errors;
}

test('最小身份有效，可选字段缺失不补齐', () => {
  const c = fixture(); const result = success(validateCompound(c));
  expect(result).toBe(c);
  for (const key of ['cas', 'nameZh', 'averageMolarMass', 'monoisotopicMass']) expect(Object.hasOwn(result, key)).toBe(false);
});
test('显式未知MW/CAS/描述保持null，平均与精确质量不互补', () => {
  const c: Compound = { ...fixture(), cas: null, nameZh: null, nameEn: null, molecularFormula: null,
    averageMolarMass: { kind: 'average', value: null, unit: 'g/mol' },
    monoisotopicMass: { kind: 'monoisotopic', value: 101.234, unit: 'Da' } };
  expect(success(validateCompound(c))).toBe(c);
  expect(c.averageMolarMass?.value).toBeNull();
  expect(success(validateCompound({ ...c, averageMolarMass: null, monoisotopicMass: null })).monoisotopicMass).toBeNull();
});
test.each([undefined, null, '', '  ', 1, {}, NaN])('非法ID %j被定位且不伪造ID', id => {
  expect(failure({ ...fixture(), compoundId: id })[0]).toMatchObject({ path: 'compound.compoundId', compoundId: null });
});
test('ID区分大小写、可Unicode，不从CAS派生', () => {
  for (const id of ['Compound A', 'compound a', '化合物-1']) expect(success(validateCompound({ ...fixture(), compoundId: id })).compoundId).toBe(id);
});
test.each(['50-00-1', '50000', '050-00-0', '1-00-1', '12345678-00-0', '50-0-0', ' 50-00-0', '５０-００-０'])('非法CAS格式/校验位 %s', cas => {
  expect(failure({ ...fixture(), cas })[0]).toMatchObject({ code: 'invalid-cas', path: 'compound.cas' });
});
test.each([null, '50-00-0', '64-17-5'])('CAS可空或格式有效，但不升级核验状态 %s', cas => {
  expect(success(validateCompound({ ...fixture(), cas })).verificationStatus).toBe('user-input');
});
test('身份不按CAS/名称归并；盐型、水合与未知分别保留', () => {
  const variants = [
    { saltForm: null, hydrationState: null },
    { saltForm: 'fixture free form', hydrationState: 'fixture anhydrous' },
    { saltForm: 'fixture salt', hydrationState: 'fixture monohydrate' },
  ].map((chemicalForm, i) => success(validateCompound({ ...fixture(), compoundId: `identity-${i}`, cas: '50-00-0', chemicalForm })));
  expect(new Set(variants.map(c => c.compoundId)).size).toBe(3);
  expect(variants.map(c => c.chemicalForm)).toStrictEqual([
    { saltForm: null, hydrationState: null },
    { saltForm: 'fixture free form', hydrationState: 'fixture anhydrous' },
    { saltForm: 'fixture salt', hydrationState: 'fixture monohydrate' },
  ]);
  // 仅模拟外键使用，不声明已有InventoryItem模型/CRUD实现。
  const bottles = [{ bottleId: 'bottle-a', compoundId: variants[0]!.compoundId }, { bottleId: 'bottle-b', compoundId: variants[0]!.compoundId }];
  const before = structuredClone(bottles);
  variants.forEach(c => validateCompound(c));
  expect(bottles).toStrictEqual(before); expect(bottles).toHaveLength(2);
});
test('禁止把瓶、模式、纯度或密度直接塞进身份模型', () => {
  for (const key of ['inventoryItemId', 'brand', 'dosingMode', 'purityPercent', 'densityReferences']) {
    expect(failure({ ...fixture(), [key]: 'extra' })[0]).toMatchObject({ code: 'unexpected-field', path: `compound.${key}` });
  }
});
test.each([0, -1, NaN, Infinity, -Infinity, '100'])('非法质量数值 %j', value => {
  for (const [key, kind, unit] of [['averageMolarMass', 'average', 'g/mol'], ['monoisotopicMass', 'monoisotopic', 'Da']]) {
    expect(failure({ ...fixture(), [key!]: { kind, unit, value } })[0]?.path).toBe(`compound.${key}.value`);
  }
});
test('种类/单位/缺失value不容混用，已知极值不施加任意上限', () => {
  expect(failure({ ...fixture(), averageMolarMass: { kind: 'monoisotopic', value: 1, unit: 'Da' } })[0]?.code).toBe('invalid-mass-kind');
  expect(failure({ ...fixture(), monoisotopicMass: { kind: 'monoisotopic', value: 1, unit: 'g/mol' } })[0]?.code).toBe('invalid-unit');
  expect(failure({ ...fixture(), averageMolarMass: { kind: 'average', unit: 'g/mol' } })[0]?.code).toBe('required');
  for (const value of [Number.MIN_VALUE, Number.MAX_VALUE]) success(validateCompound({ ...fixture(), averageMolarMass: { kind: 'average', unit: 'g/mol', value } }));
});
test('来源必填、定位、重复ID/未知字段引用校验', () => {
  for (const dataSources of [[], null, undefined, [null], [{ ...fixture().dataSources[0], reference: '' }],
    [{ ...fixture().dataSources[0], fields: [] }], [{ ...fixture().dataSources[0], fields: ['density'] }],
    [fixture().dataSources[0], fixture().dataSources[0]]]) failure({ ...fixture(), dataSources });
  expect(failure({ ...fixture(), dataSources: [{ ...fixture().dataSources[0], fields: ['nameZh'] }] })[0]).toMatchObject({ code: 'invalid-reference', path: 'compound.preferredName' });
});
test('核验不自动升级，外部声明必须覆盖每个填写字段', () => {
  const base = fixture();
  expect(failure({ ...base, verificationStatus: 'external-verified' })[0]?.code).toBe('inconsistent-verification');
  const external = { ...base, verificationStatus: 'external-verified', dataSources: [{ ...base.dataSources[0], sourceId: 'external-1', kind: 'external-reference', fields: ['preferredName'] }] };
  expect(success(validateCompound(external)).verificationStatus).toBe('external-verified');
  expect(failure({ ...external, averageMolarMass: { kind: 'average', value: 100, unit: 'g/mol' }, dataSources: [...external.dataSources, base.dataSources[0]] })[0]?.code).toBe('inconsistent-verification');
  for (const verificationStatus of ['unverified', 'conflict']) expect(success(validateCompound({ ...base, verificationStatus })).verificationStatus).toBe(verificationStatus);
});
test('按分子式计算声明需要公式和质量来源；不核实数值化学正确性', () => {
  const c = { ...fixture(), verificationStatus: 'formula-calculated',
    molecularFormula: 'fixture formula (unparsed)', averageMolarMass: { kind: 'average', value: 100, unit: 'g/mol' },
    dataSources: [{ ...fixture().dataSources[0], kind: 'formula-calculation', reference: 'fixture method/version/input formula' }] };
  success(validateCompound(c));
  expect(failure({ ...c, molecularFormula: null })[0]?.code).toBe('inconsistent-verification');
  expect(failure({ ...c, dataSources: fixture().dataSources })[0]?.code).toBe('inconsistent-verification');
  expect(failure({ ...c, averageMolarMass: null })[0]?.code).toBe('inconsistent-verification');
  failure({ ...c, verificationStatus: 'user-input' });
});
test('对象、数组、缺字段、继承字段、未定义可选值不能绕过边界', () => {
  for (const c of [null, [], '', {}, Object.create(fixture()), { ...fixture(), cas: undefined },
    { ...fixture(), aliases: [null] }, { ...fixture(), aliases: new Array(1) },
    { ...fixture(), chemicalForm: {} }, { ...fixture(), verificationStatus: 'verified' }]) failure(c);
  const inherited = Object.assign(Object.create({ cas: 'invalid' }), fixture()); failure(inherited);
});
test('冻结对象/数组和错误输入均不被修改；错误定位包含有效ID', () => {
  const c = fixture();
  Object.freeze(c.chemicalForm); Object.freeze(c.aliases);
  c.dataSources.forEach(s => { Object.freeze(s.fields); Object.freeze(s); }); Object.freeze(c.dataSources); Object.freeze(c);
  const before = structuredClone(c); expect(success(validateCompound(c))).toBe(c); expect(c).toStrictEqual(before);
  const invalid = { ...c, cas: 'bad' }; const snapshot = structuredClone(invalid);
  expect(failure(invalid)[0]?.compoundId).toBe(c.compoundId); expect(invalid).toStrictEqual(snapshot);
});
test('严格类型区分平均与精确质量及可省略字段，失败无实体', () => {
  expectTypeOf<NonNullable<Compound['averageMolarMass']>>().toEqualTypeOf<AverageMolarMass>();
  // @ts-expect-error 精确质量不能赋给平均摩尔质量。
  expectTypeOf<MonoisotopicMass>().toMatchTypeOf<AverageMolarMass>();
  // @ts-expect-error 显式undefined不是省略可选值。
  expectTypeOf({ ...fixture(), cas: undefined }).toMatchTypeOf<Compound>();
  // @ts-expect-error 模式不属于Compound字段。
  expectTypeOf<Compound['dosingMode']>().toEqualTypeOf<'mass' | 'volume'>();
  expectTypeOf<CompoundDataField>().toEqualTypeOf<typeof allFields[number]>();
});
