import { expect, expectTypeOf, test } from 'vitest';
import { resolveInventoryDensity, validateInventoryDensityBinding } from '../../src/inventory/density-binding';
import type { DensityUseConfirmation, InventoryDensityBinding, InventoryDensityContext, InventoryDensityResolutionResult, InventoryDensitySelectionRequest } from '../../src/inventory/density-binding';
import type { Compound, DensityReference } from '../../src/chemistry/types';
import type { InventoryItem } from '../../src/inventory/types';
import { volumeFromMass, massFromVolume } from '../../src/calculator/density';

// 全部为虚构结构/流程fixture，不为三乙胺、HCl或任何真实化学品提供物性数值。
function compound(id = 'compound-a'): Compound {
  return { compoundId: id, preferredName: `fixture ${id}`, aliases: [], chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'user-input', dataSources: [{ sourceId: 'entry', kind: 'user-input', reference: 'fixture identity', fields: ['preferredName'] }] };
}
function item(id = 'item-a'): InventoryItem {
  return { inventoryItemId: id, compoundId: 'compound-a', laboratoryId: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 'entry', kind: 'user-input', reference: 'fixture bottle', fields: ['inventoryItemId', 'compoundId', 'purity'] }] };
}
function reference(id = 'ref-a'): DensityReference {
  return { id, compoundId: 'compound-a', value: 0.8, unit: 'g/mL', referenceTemperatureC: 20, compositionCondition: 'fixture pure material condition', applicableTemperatureRangeC: null, notes: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 'entry', kind: 'user-input', reference: 'fixture property source', sourceUrl: 'https://example.invalid/fixture', fields: ['value', 'referenceTemperatureC', 'compositionCondition', 'applicableTemperatureRangeC'] }] };
}
function context(): InventoryDensityContext {
  return { compounds: [compound(), compound('compound-b')], items: [item(), item('item-b')], references: [reference(), { ...reference('ref-b'), value: 0.82, referenceTemperatureC: 25 }] };
}
function binding(): InventoryDensityBinding { return { inventoryItemId: 'item-a', referenceIds: ['ref-a'], bottleDensity: null }; }
const confirmation: DensityUseConfirmation = { compositionReview: 'compatible', evidence: 'fixture: actual bottle composition reviewed against source', acceptUncorrectedReference: true, conflictReason: null };
const request: InventoryDensitySelectionRequest = { kind: 'reference', referenceId: 'ref-a', confirmation };
function resolve(b: unknown = binding(), c: InventoryDensityContext = context(), r: unknown = request) { return resolveInventoryDensity(b, c, r); }
function resolved(r: InventoryDensityResolutionResult) { if (r.status !== 'resolved') throw new Error(JSON.stringify(r)); return r; }
function errors(r: ReturnType<typeof validateInventoryDensityBinding> | InventoryDensityResolutionResult) {
  if (r.status !== 'error') throw new Error('预期error'); expect(Object.keys(r)).toEqual(['status', 'errors']); return r.errors;
}
function pending(r: InventoryDensityResolutionResult) { if (r.status !== 'confirmation-required') throw new Error(JSON.stringify(r)); expect(r).not.toHaveProperty('densityGPerMl'); return r; }

test('合法绑定和显式通用选择，未绑定目录项不自动成为候选', () => {
  const b = binding(), c = context(); const valid = validateInventoryDensityBinding(b, c);
  if (valid.status !== 'success') throw new Error(JSON.stringify(valid)); expect(valid.binding).toBe(b);
  const r = resolved(resolve(b, c)); expect(r.densityGPerMl).toBe(0.8); expect(r.origin).toBe('reference');
  expect(r.candidates).toHaveLength(1); expect(r.densityReference).toBe(c.references[0]); expect(r.confirmation).toBe(confirmation);
  expect(r.densityReference.dataSources).toBe(c.references[0]!.dataSources); expect(r.temperatureCorrection).toBe('not-applied');
});
test('瓶专属记录仅在显式选择后覆盖，不回写通用目录', () => {
  const c = context(), b = { ...binding(), bottleDensity: { ...reference('bottle-density-a'), value: 0.9 } };
  const before = structuredClone(c);
  const r = resolved(resolve(b, c, { kind: 'bottle', confirmation: { ...confirmation, conflictReason: 'fixture specific bottle measurement chosen' } }));
  expect(r.origin).toBe('bottle'); expect(r.inventoryItemId).toBe('item-a'); expect(r.densityReferenceId).toBe('bottle-density-a'); expect(r.densityGPerMl).toBe(0.9);
  expect(c).toStrictEqual(before);
  const other = resolve({ ...binding(), inventoryItemId: 'item-b' }, c, { kind: 'bottle', confirmation });
  expect(errors(other)[0]?.code).toBe('invalid-reference'); // A瓶记录不会泄漏到B瓶。
});
test('同化合物两瓶可以分别明确选通用或各自专属密度', () => {
  const a = resolved(resolve({ inventoryItemId: 'item-a', referenceIds: [], bottleDensity: reference('bottle-a') }, context(), { kind: 'bottle', confirmation }));
  const b = resolved(resolve({ inventoryItemId: 'item-b', referenceIds: [], bottleDensity: { ...reference('bottle-b'), value: 0.95 } }, context(), { kind: 'bottle', confirmation }));
  expect([a.inventoryItemId, b.inventoryItemId]).toEqual(['item-a', 'item-b']); expect(a.densityGPerMl).not.toBe(b.densityGPerMl);
  expect(resolved(resolve({ ...binding(), inventoryItemId: 'item-b' })).inventoryItemId).toBe('item-b');
});
test('未选择时单候选也不自动采用；未知密度配置不补值', () => {
  const r = resolve(binding(), context(), { kind: 'none' }); expect(r.status).toBe('selection-required'); expect(r).not.toHaveProperty('densityGPerMl');
  const empty = { ...binding(), referenceIds: [] };
  const missing = resolve(empty, context(), { kind: 'none' }); expect(missing).toEqual({ status: 'missing', candidates: [], warnings: [] });
  errors(resolve(empty)); // 不能通过请求回退到未绑定目录。
});
test('多候选不同温度/数值不平均、不自动判物性冲突，需选择理由', () => {
  const b = { ...binding(), referenceIds: ['ref-a', 'ref-b'] };
  const none = resolve(b, context(), { kind: 'none' }); expect(none.status).toBe('selection-required');
  if (none.status === 'selection-required') { expect(none.warnings).toEqual(['multiple-candidates']); expect(none.candidates.map(c => c.densityReference.referenceTemperatureC)).toEqual([20, 25]); }
  expect(pending(resolve(b)).reasons).toContain('conflict-reason-required');
  const selected = resolved(resolve(b, context(), { kind: 'reference', referenceId: 'ref-b', confirmation: { ...confirmation, conflictReason: 'fixture selected second source after review' } }));
  expect(selected.densityGPerMl).toBe(0.82); expect(selected.densityReference.referenceTemperatureC).toBe(25); expect(selected.warnings).toContain('multiple-candidates');
});
test('reported-conflict不因人工选择清除，其他候选冲突亦需确认', () => {
  const c = context(); const refs = [c.references[0]!, { ...c.references[1]!, verificationStatus: 'conflict' as const }];
  const b = { ...binding(), referenceIds: ['ref-a', 'ref-b'] };
  expect(pending(resolve(b, { ...c, references: refs })).warnings).toContain('reported-conflict');
  const r = resolved(resolve(b, { ...c, references: refs }, { ...request, confirmation: { ...confirmation, conflictReason: 'fixture acknowledged conflicting source' } }));
  expect(r.warnings).toContain('reported-conflict'); expect(refs[1]!.verificationStatus).toBe('conflict');
  const single = { ...context(), references: [{ ...reference(), verificationStatus: 'conflict' as const }] };
  expect(pending(resolve(binding(), single)).reasons).toContain('conflict-reason-required');
});
test('绕过瓶值选通用要理由，错误选择不得静默替换为瓶值', () => {
  const b = { ...binding(), bottleDensity: reference('bottle-a') };
  pending(resolve(b));
  expect(resolved(resolve(b, context(), { ...request, confirmation: { ...confirmation, conflictReason: 'fixture explicitly bypass bottle entry' } })).origin).toBe('reference');
  errors(resolve(b, context(), { kind: 'reference', referenceId: 'missing', confirmation }));
});
test('缺确认保持待确认，不构造默认确认', () => {
  for (const r of [{ kind: 'reference', referenceId: 'ref-a' }, { kind: 'reference', referenceId: 'ref-a', confirmation: null }]) expect(pending(resolve(binding(), context(), r)).reasons).toContain('confirmation-missing');
});
test.each([
  [{ ...confirmation, compositionReview: 'unknown' }, 'composition-review-required'],
  [{ ...confirmation, evidence: null }, 'composition-evidence-required'],
  [{ ...confirmation, acceptUncorrectedReference: false }, 'uncorrected-reference-not-accepted'],
] as const)('必要适用性确认缺失 %j', (conf, reason) => { expect(pending(resolve(binding(), context(), { ...request, confirmation: conf })).reasons).toContain(reason); });
test('纯物质/混合溶液不匹配必须失败，未知组成不能强制resolved', () => {
  // 对应纯胺与不同规格胺、纯HCl与盐酸水溶液场景；不提供真实物性。
  const mismatch = resolve(binding(), context(), { ...request, confirmation: { ...confirmation, compositionReview: 'mismatch' } });
  expect(errors(mismatch)[0]).toMatchObject({ path: 'request.confirmation.compositionReview', inventoryItemId: 'item-a', densityReferenceId: 'ref-a' });
  const c = context(); expect(pending(resolve(binding(), { ...c, references: [{ ...reference(), compositionCondition: null }] })).reasons).toContain('composition-unknown');
});
test.each(['mass-percent', 'hplc-area-percent', 'assay-percent'] as const)('库存%s不能自动确认组成', kind => {
  const c = context(); const items = [{ ...item(), purity: { kind, value: 95, unit: 'percent' as const, method: null } }];
  const r = resolve(binding(), { ...c, items }, { ...request, confirmation: null }); expect(r.status).toBe('confirmation-required');
  const u = resolve(binding(), { ...c, items, references: [{ ...reference(), compositionCondition: null }] }); expect(u.status).toBe('confirmation-required');
});
test('不按字符串/同Compound自行判组成，未核实来源不升级', () => {
  const ref = { ...reference(), compositionCondition: 'fixture solution X mass composition Y' };
  const c = { ...context(), references: [ref] };
  pending(resolve(binding(), c, { ...request, confirmation: { ...confirmation, compositionReview: 'unknown' } }));
  const r = resolved(resolve(binding(), c)); expect(r.densityReference.verificationStatus).toBe('user-input'); expect(r.warnings).toContain('unverified-source');
});
test('未知温度/范围保留null；不修改已知温区或推断实际温度', () => {
  const r = resolved(resolve(binding(), { ...context(), references: [{ ...reference(), referenceTemperatureC: null }] }));
  expect(r.densityReference.referenceTemperatureC).toBeNull(); expect(r.densityReference.applicableTemperatureRangeC).toBeNull();
  expect(r.warnings).toEqual(expect.arrayContaining(['not-temperature-corrected', 'unknown-reference-temperature', 'unknown-temperature-range']));
  const range = { min: 10, max: 30 };
  const other = resolved(resolve(binding(), { ...context(), references: [{ ...reference(), applicableTemperatureRangeC: range }] }));
  expect(other.densityReference.applicableTemperatureRangeC).toBe(range); expect(other.temperatureCorrection).toBe('not-applied');
});
test('来源完整声明和结构成功均不等于外部核实；不访问URL', () => {
  const ref = reference(); const c: InventoryDensityContext = { ...context(), references: [{ ...ref, verificationStatus: 'external-verified' as const, dataSources: [{ ...ref.dataSources[0], kind: 'external-reference' as const }] }] };
  const r = resolved(resolve(binding(), c)); expect(r.densityReference.verificationStatus).toBe('external-verified'); expect(r.warnings).not.toContain('unverified-source');
  expect(r.densityReference.dataSources[0].sourceUrl).toBe('https://example.invalid/fixture');
});
test.each([null, undefined, [], {}, { ...binding(), inventoryItemId: '' }, { ...binding(), inventoryItemId: 1 }, { ...binding(), referenceIds: undefined }, { ...binding(), bottleDensity: undefined }, { ...binding(), extra: true }, Object.create(binding()), { ...binding(), referenceIds: new Array(1) }, { ...binding(), referenceIds: [null] }])('拒绝非法绑定形状/ID %j', b => { errors(validateInventoryDensityBinding(b, context())); });
test('悬空/重复引用/不存在库存/未关联Compound/跨化合物均失败', () => {
  const c = context();
  for (const b of [{ ...binding(), inventoryItemId: 'missing' }, { ...binding(), referenceIds: ['missing'] }, { ...binding(), referenceIds: ['ref-a', 'ref-a'] }, { ...binding(), bottleDensity: { ...reference('bottle-a'), compoundId: 'compound-b' } }, { ...binding(), bottleDensity: reference('ref-a') }]) errors(resolve(b, c));
  errors(resolve(binding(), { ...c, items: [{ ...item(), compoundId: null }] }));
  errors(resolve(binding(), { ...c, items: [{ ...item(), compoundId: 'unknown' }] }));
  errors(resolve(binding(), { ...c, references: [{ ...reference(), compoundId: 'compound-b' }] }));
});
test('不同盐型/水合身份不因名称/CAS近似而混用，变更后重新验证', () => {
  const c = context(); const other = { ...compound('compound-b'), chemicalForm: { saltForm: 'fixture salt', hydrationState: 'fixture hydrate' } };
  const altered = { ...c, compounds: [compound(), other], references: [{ ...reference(), compoundId: other.compoundId }] };
  errors(resolve(binding(), altered));
  expect(resolved(resolve()).densityReference.compoundId).toBe('compound-a');
  const changed = { ...context(), references: [{ ...reference(), compositionCondition: null }] };
  pending(resolve(binding(), changed)); // 同一确认不能跳过重新验证。
});
test('上下文重复ID、无效结构/外键不能被Map覆盖', () => {
  const c = context();
  for (const broken of [{ ...c, compounds: [compound(), compound()] }, { ...c, items: [item(), item()] }, { ...c, references: [reference(), reference()] }, { ...c, references: [{ ...reference(), compoundId: 'missing' }] }, { ...c, compounds: [] }, { ...c, references: new Array(1) }, { ...c, compounds: new Array(1) }, { ...c, items: new Array(1) }, { ...c, items: null }, { ...c, compounds: null }, null, {}, []]) errors(resolve(binding(), broken as unknown as InventoryDensityContext));
});
test.each([0, -1, NaN, Infinity, -Infinity, null, '0.8'])('通用与瓶记录非法密度 %j复用原错误定位', value => {
  const c = context(); const r = resolve(binding(), { ...c, references: [{ ...reference(), value }] } as unknown as InventoryDensityContext);
  expect(errors(r)[0]?.path).toBe('context.references[0].value');
  expect(errors(resolve({ ...binding(), bottleDensity: { ...reference('bottle-a'), value } }))[0]?.path).toBe('binding.bottleDensity.value');
});
test('非法单位/来源/温区沿用旧验证器；合法数值极端不改精度', () => {
  for (const patch of [{ unit: 'kg/m3' }, { dataSources: [] }, { applicableTemperatureRangeC: { min: 25, max: 20 } }]) errors(resolve({ ...binding(), bottleDensity: { ...reference('bottle-a'), ...patch } }));
  for (const value of [Number.MIN_VALUE, Number.MAX_VALUE, 0.8123456789012345]) expect(resolved(resolve(binding(), { ...context(), references: [{ ...reference(), value }] })).densityGPerMl).toBe(value);
});
test.each([null, undefined, {}, [], { kind: 'auto' }, { kind: 'none', confirmation }, { kind: 'bottle', referenceId: 'ref-a' }, { kind: 'reference', referenceId: '' }, { ...request, confirmation: undefined }, { ...request, confirmation: { ...confirmation, evidence: '' } }, { ...request, confirmation: { ...confirmation, acceptUncorrectedReference: 'true' } }, { ...request, confirmation: { ...confirmation, compositionReview: 'auto' } }, Object.create(request)])('非法请求不能取得密度 %j', r => { errors(resolveInventoryDensity(binding(), context(), r)); });
test('深冻结绑定/上下文/请求：成功及失败不修改，元数据不丢失', () => {
  function freeze(v: unknown): void { if (v !== null && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } }
  const b = binding(), c = context(), r = { ...request, confirmation: { ...confirmation } }; freeze(b); freeze(c); freeze(r);
  const before = structuredClone({ b, c, r }); resolved(resolve(b, c, r)); errors(resolve(b, c, { kind: 'bottle', confirmation }));
  expect({ b, c, r }).toStrictEqual(before);
});
test('仅resolved数值由调用者显式交TASK-010，不复制转换公式', () => {
  const r = resolved(resolve());
  const volume = volumeFromMass({ value: 80, unit: 'mg' }, r.densityGPerMl, 'uL');
  const mass = massFromVolume({ value: 0.1, unit: 'mL' }, r.densityGPerMl, 'g');
  if (volume.status !== 'success' || mass.status !== 'success') throw new Error('预期换算成功');
  expect(volume.volume.value).toBeCloseTo(100, 12); expect(mass.mass.value).toBeCloseTo(0.08, 12);
  expect(volume.volume.unit).toBe('uL'); expect(mass.mass.unit).toBe('g');
});
test('非resolved类型没有有效密度字段；候选参考复用原DensityReference', () => {
  expectTypeOf<Extract<InventoryDensityResolutionResult, { status: 'resolved' }>['densityReference']>().toEqualTypeOf<DensityReference>();
  // @ts-expect-error 未解析状态不能读取顶层计算密度。
  expectTypeOf<Exclude<InventoryDensityResolutionResult, { status: 'resolved' }>['densityGPerMl']>().toEqualTypeOf<number>();
});
