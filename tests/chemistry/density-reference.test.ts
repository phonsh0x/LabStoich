import { expect, expectTypeOf, test } from 'vitest';
import { validateDensityReference } from '../../src/chemistry/density-reference';
import { validateCompound } from '../../src/chemistry/validation';
import type { Compound, CompoundDataSource, CompoundValidationError, DataSourceKind, DensityDataSource, DensityReference, DensityReferenceValidationError, VerificationStatus } from '../../src/chemistry/types';

// 全部为虚构结构fixture，不是对任何化学品密度/来源真实性的核验。
function fixture(): DensityReference {
  return { id: 'density-1', compoundId: 'compound-1', value: 0.8, unit: 'g/mL', referenceTemperatureC: null,
    compositionCondition: null, applicableTemperatureRangeC: null, notes: null, verificationStatus: 'user-input',
    dataSources: [{ sourceId: 'source-1', kind: 'user-input', reference: '虚构手录/条目1', fields: ['value', 'referenceTemperatureC', 'compositionCondition', 'applicableTemperatureRangeC'] }] };
}
function valid(input: unknown) {
  const r = validateDensityReference(input); if (r.status !== 'success') throw new Error(JSON.stringify(r)); return r.densityReference;
}
function errors(input: unknown) {
  const r = validateDensityReference(input); if (r.status !== 'error') throw new Error('预期失败');
  expect(Object.keys(r)).toEqual(['status', 'errors']); return r.errors;
}
test('最小记录保留未知温度/组成/范围，不生成默认', () => {
  const d = fixture(); expect(valid(d)).toBe(d); expect(d.referenceTemperatureC).toBeNull(); expect(d.applicableTemperatureRangeC).toBeNull();
});
test('Compound一对多、不同来源/温度/组成互不覆盖，按ID而非CAS关联', () => {
  const c: Compound = { compoundId: 'compound-1', preferredName: '虚构身份', aliases: [], chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'user-input', dataSources: [{ sourceId: 'entry', kind: 'user-input', reference: 'fixture', fields: ['preferredName'] }] };
  expect(validateCompound(c).status).toBe('success');
  const refs = [20, 25, null].map((referenceTemperatureC, i) => valid({ ...fixture(), id: `density-${i}`, compoundId: c.compoundId, referenceTemperatureC, value: 0.8 + i * 0.01, compositionCondition: i ? 'fixture mixture composition A' : 'fixture pure condition', dataSources: [{ ...fixture().dataSources[0], sourceId: `source-${i}` }] }));
  expect(new Set(refs.map(r => r.id)).size).toBe(3); expect(refs.every(r => r.compoundId === c.compoundId)).toBe(true);
  expect(refs.map(r => r.referenceTemperatureC)).toEqual([20, 25, null]); expect(Object.hasOwn(c, 'density')).toBe(false);
});
test.each([null, undefined, 0, -1, NaN, Infinity, -Infinity, '0.8'])('非法/未知密度 %j', value => {
  expect(errors({ ...fixture(), value })[0]?.path).toBe('densityReference.value');
});
test('极小/极大正有限密度允许，不舍入填位；负摄氏温度允许', () => {
  for (const value of [Number.MIN_VALUE, Number.MAX_VALUE, 0.8123456789012345]) expect(valid({ ...fixture(), value, referenceTemperatureC: -20 }).value).toBe(value);
});
test.each([NaN, Infinity, -Infinity, '20', undefined, -273.151])('非法参考温度 %j', referenceTemperatureC => {
  expect(errors({ ...fixture(), referenceTemperatureC })[0]?.path).toBe('densityReference.referenceTemperatureC');
});
test('参考点与范围独立；不推断范围，边界和单点声明允许', () => {
  expect(valid({ ...fixture(), referenceTemperatureC: 20 }).applicableTemperatureRangeC).toBeNull();
  for (const referenceTemperatureC of [null, 0, 20]) valid({ ...fixture(), referenceTemperatureC, applicableTemperatureRangeC: { min: 0, max: 20 } });
  valid({ ...fixture(), referenceTemperatureC: 20, applicableTemperatureRangeC: { min: 20, max: 20 } });
  valid({ ...fixture(), referenceTemperatureC: -273.15 });
});
test.each([{ min: 25, max: 20 }, { min: NaN, max: 20 }, { min: 0, max: Infinity }, { min: -274, max: 0 }, {}, { min: 0 }, [], undefined])('非法温区 %j', applicableTemperatureRangeC => { errors({ ...fixture(), applicableTemperatureRangeC }); });
test('参考温度不在声明温区内则定位错误', () => { expect(errors({ ...fixture(), referenceTemperatureC: 25, applicableTemperatureRangeC: { min: 0, max: 20 } })[0]?.path).toBe('densityReference.referenceTemperatureC'); });
test.each([null, undefined, '', '  ', 1])('两个ID均严格校验 %j', id => {
  expect(errors({ ...fixture(), id })[0]?.densityReferenceId).toBeNull();
  expect(errors({ ...fixture(), compoundId: id })[0]?.compoundId).toBeNull();
});
test('单位/额外字段/继承字段/稀疏数组不能绕过验证', () => {
  for (const unit of ['kg/m3', 'g/ml', null, undefined, 1]) errors({ ...fixture(), unit });
  for (const input of [null, [], {}, Object.create(fixture()), { ...fixture(), dataSources: new Array(1) }]) errors(input);
  for (const k of ['cas', 'dosingMode', 'inventoryItemId', 'thermalExpansionCoefficient']) expect(errors({ ...fixture(), [k]: 1 })[0]?.code).toBe('unexpected-field');
});
test('来源非空、来源ID记录内唯一，跨记录同来源允许', () => {
  for (const dataSources of [[], null, undefined, [null], [{ ...fixture().dataSources[0], reference: '' }], [{ ...fixture().dataSources[0], fields: [] }], [{ ...fixture().dataSources[0], fields: ['averageMolarMass'] }], [fixture().dataSources[0], fixture().dataSources[0]]]) errors({ ...fixture(), dataSources });
  valid(fixture()); valid({ ...fixture(), id: 'density-other', referenceTemperatureC: 20 });
});
test('所有已知适用条件需要来源，未知组成保持null，空白非法', () => {
  for (const compositionCondition of ['', '  ', undefined, 95]) errors({ ...fixture(), compositionCondition });
  for (const compositionCondition of ['fixture mass fraction 95% (confirmed basis)', 'fixture mixture A/B composition']) valid({ ...fixture(), compositionCondition });
  const dataSources = [{ ...fixture().dataSources[0], fields: ['value'] }];
  for (const extra of [{ referenceTemperatureC: 20 }, { compositionCondition: 'fixture composition' }, { applicableTemperatureRangeC: { min: 0, max: 20 } }]) expect(errors({ ...fixture(), ...extra, dataSources })[0]?.code).toBe('invalid-reference');
});
test('复用核验分类，禁止仅凭结构/身份成功升级状态', () => {
  for (const verificationStatus of ['user-input', 'unverified', 'conflict']) expect(valid({ ...fixture(), verificationStatus }).verificationStatus).toBe(verificationStatus);
  for (const verificationStatus of ['verified', 'external-verified', 'formula-calculated', null]) errors({ ...fixture(), verificationStatus });
  for (const [verificationStatus, kind] of [['external-verified', 'external-reference'], ['formula-calculated', 'formula-calculation']]) valid({ ...fixture(), verificationStatus, dataSources: [{ ...fixture().dataSources[0], kind, reference: 'fixture source/method/version' }] });
  errors({ ...fixture(), verificationStatus: 'external-verified', referenceTemperatureC: 20, dataSources: [{ ...fixture().dataSources[0], sourceId: 'external', kind: 'external-reference', fields: ['value'] }, fixture().dataSources[0]] });
});
test('可选URL只检查http(s)语法，不访问；来源描述不以URL替代', () => {
  for (const sourceUrl of [null, 'https://example.invalid/fixture', 'http://example.invalid/fixture']) valid({ ...fixture(), dataSources: [{ ...fixture().dataSources[0], sourceUrl }] });
  for (const sourceUrl of [undefined, '', 'bad url', 'file:///data', 1]) errors({ ...fixture(), dataSources: [{ ...fixture().dataSources[0], sourceUrl }] });
});
test('深冻结成功/错误输入均不修改，接口类型兼容', () => {
  const d = fixture(); d.dataSources.forEach(s => { Object.freeze(s.fields); Object.freeze(s); }); Object.freeze(d.dataSources); Object.freeze(d);
  const before = structuredClone(d); expect(valid(d)).toBe(d); expect(d).toStrictEqual(before);
  const bad = Object.freeze({ ...d, value: 0 }); const snapshot = structuredClone(bad); errors(bad); expect(bad).toStrictEqual(snapshot);
  expectTypeOf<DensityReference['compoundId']>().toEqualTypeOf<Compound['compoundId']>();
  expectTypeOf<DensityReference['verificationStatus']>().toEqualTypeOf<VerificationStatus>();
  expectTypeOf<DensityDataSource['kind']>().toEqualTypeOf<DataSourceKind>();
  expectTypeOf<Pick<DensityDataSource, 'sourceId' | 'kind' | 'reference'>>().toEqualTypeOf<Pick<CompoundDataSource, 'sourceId' | 'kind' | 'reference'>>();
  expectTypeOf<DensityReferenceValidationError>().toExtend<CompoundValidationError>();
});
