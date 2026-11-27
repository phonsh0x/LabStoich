import { expect, test } from 'vitest';
import { calculateWorkbench, densityFor } from '../../src/ui/calculation';
import type { CalculationRowInput } from '../../src/ui/calculation';
import { massFromAmount, amountFromMass } from '../../src/calculator/mass-amount';
import { weighingMassFromPureMass, effectiveAmountFromWeighedMass } from '../../src/calculator/purity';
import { amountQuantity, massQuantity, volumeQuantity, parseNumber } from '../../src/ui/format';
import type { InventoryDensityContext } from '../../src/inventory/density-binding';

function row(id: string, patch: Partial<CalculationRowInput> = {}): CalculationRowInput {
  return { id, inventoryItemId: null, mw: 200, eq: 1, purity: 100, purityKind: 'mass-percent', density: null, densitySelection: { kind: 'manual' }, temp: null, mode: 'mass', actualMassMg: null, actualVolumeUL: null, ...patch };
}
const base = () => row('base', { eq: 1.2, actualMassMg: 120 }); // 0.6mmol实际有效量
function run(target: CalculationRowInput) { return calculateWorkbench([base(), target], 'base').get(target.id)!; }
test('非1eq基准、小数eq/改eq/改MW实时调用正式模块', () => {
  expect(run(row('a', { eq: 2.5 })).mmol).toBeCloseTo(1.25, 14);
  const changed = run(row('a', { eq: 1.1, mw: 101.19 }));
  const pure = massFromAmount(0.55, { kind: 'average', value: 101.19, unit: 'g/mol' }, 'mg');
  if (pure.status !== 'success') throw new Error('core'); expect(changed.massMg).toBeCloseTo(pure.mass.value, 12);
  expect(changed.mmol).toBeCloseTo(0.55, 14);
});
test('99%只对目标实际称量修正一次，区分理论和实际', () => {
  const r = run(row('a', { eq: 1.2, purity: 99, actualMassMg: 125 }));
  const w = weighingMassFromPureMass({ value: 120, unit: 'mg' }, 99);
  const n = effectiveAmountFromWeighedMass({ value: 125, unit: 'mg' }, { kind: 'average', value: 200, unit: 'g/mol' }, 99);
  if (w.status !== 'success' || n.status !== 'success') throw new Error('core');
  expect(r.theoreticalMassMg).toBe(120); expect(r.massMg).toBe(w.requiredWeighingMass.value); expect(r.actualMmol).toBe(n.effectiveAmount.value);
  expect(r.actualMmol).not.toBe(r.mmol);
});
test('基准实际称量先纯度修正再eq分配，不重复套基准纯度', () => {
  const rows = [row('base', { eq: 1, actualMassMg: 125, purity: 80 }), row('a', { eq: 1.05, purity: 50 })];
  const r = calculateWorkbench(rows, 'base'); expect(r.get('base')!.actualMmol).toBeCloseTo(0.5, 14);
  expect(r.get('a')!.massMg).toBeCloseTo(210, 12);
});
test.each(['hplc-area-percent', 'assay-percent'] as const)('指标%s仅按质量纯度假设计算，可显式选用独立质量数据', purityKind => {
  const target = row('a', { purityKind, purity: 99 });
  expect(run(target)).toMatchObject({ massMg: 100, issue: null, purityAssumption: 'non-mass-indicator' });
  const r = calculateWorkbench([base(), target], 'base', new Map([['a', 95]])).get('a')!;
  expect(r.massMg).toBeCloseTo(100 / 0.95, 12);
  expect(r.purityAssumption).toBeNull();
  expect(target).toMatchObject({ purityKind, purity: 99 });
});
test.each([0, -1, 101, NaN, Infinity])('非法纯度 %j 不补值', purity => {
  const r = run(row('a', { purity }));
  expect(r).toMatchObject({ mmol: 0.5, massMg: null, purityAssumption: null });
  expect(r.issue).toContain('纯度');
});
test.each(['bad', 'NaN', 'Infinity', '0x10'])('非空纯度原文 %s 不能按空值处理', raw => {
  const patch = { purity: null, purityKind: 'unknown' as const, rawInputs: { purity: raw } };
  expect(run(row('a', patch))).toMatchObject({ mmol: 0.5, massMg: null, purityAssumption: null, issue: '纯度数值无效' });
  const rows = [{ ...base(), ...patch }, row('a')];
  expect(calculateWorkbench(rows, 'base').get('a')).toMatchObject({ mmol: null, massMg: null, issue: '基准实际投料无效：纯度数值无效' });
});
test('各行独立，错误行不会阻断其他合法行；基准错误会清除全部输出', () => {
  const rows = [base(), row('a'), row('bad', { mw: null }), row('other', { eq: 2 })];
  const r = calculateWorkbench(rows, 'base'); expect(r.get('a')!.massMg).not.toBeNull(); expect(r.get('bad')!.massMg).toBeNull(); expect(r.get('other')!.mmol).toBeCloseTo(1, 14);
  const invalid = calculateWorkbench([{ ...base(), actualMassMg: null }, ...rows.slice(1)], 'base'); expect([...invalid.values()].every(r => r.massMg === null)).toBe(true);
  expect([...calculateWorkbench(rows, null).values()].every(r => r.issue?.includes('基准'))).toBe(true);
});
test('自由切换基准ID、不改实际记录，零实际投料合法', () => {
  const rows = [base(), row('a', { actualMassMg: 100 })], before = structuredClone(rows);
  expect(calculateWorkbench(rows, 'a').get('a')!.actualMmol).toBe(0.5); expect(rows).toStrictEqual(before);
  expect(calculateWorkbench([row('base', { actualMassMg: 0 })], 'base').get('base')!.mmol).toBe(0);
});
test('质量/体积混合模式及体积基准使用实际量取量和密度', () => {
  const target = run(row('a', { mode: 'volume', density: 0.8, eq: 1.2 }));
  expect(target.volumeUL).toBeCloseTo(150, 12); expect(target.warnings.join('')).toContain('手动');
  const r = calculateWorkbench([row('base', { mode: 'volume', density: 0.8, actualVolumeUL: 125, eq: 2 }), row('a', { eq: 1 })], 'base');
  expect(r.get('base')!.actualMmol).toBeCloseTo(0.5, 14); expect(r.get('a')!.mmol).toBeCloseTo(0.25, 14);
});
test.each([null, 0, -1, NaN, Infinity])('密度 %j无效只清体积、不伪造结果', density => { const r = run(row('a', { mode: 'volume', density })); expect(r.volumeUL).toBeNull(); expect(r.issue).toContain('密度'); expect(r.mmol).not.toBeNull(); });
test('手动密度不冒充库存核验，不应用温度值', () => {
  const r = row('a', { mode: 'volume', density: 0.8 });
  expect(run(r).volumeUL).toBe(run({ ...r, temp: 99 }).volumeUL);
  expect(densityFor(r).warnings.join('')).toContain('未核验');
});
function inventory(): InventoryDensityContext {
  return { compounds: [{ compoundId: 'c', preferredName: 'fixture', aliases: [], chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture identity', fields: ['preferredName'] }] }],
    items: [{ inventoryItemId: 'bottle', compoundId: 'c', laboratoryId: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture bottle', fields: ['inventoryItemId', 'compoundId'] }] }],
    references: [{ id: 'd', compoundId: 'c', value: 0.8, unit: 'g/mL', referenceTemperatureC: null, compositionCondition: 'fixture composition', applicableTemperatureRangeC: null, notes: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture density', fields: ['value', 'compositionCondition'] }] }] };
}
test('库存密度严格经过TASK-012，数字输入不能绕过选择/组成确认', () => {
  const ctx = inventory();
  const r = row('a', { mode: 'volume', density: 999, inventoryItemId: 'bottle', densitySelection: { kind: 'inventory', binding: { inventoryItemId: 'bottle', referenceIds: ['d'], bottleDensity: null }, context: ctx, request: { kind: 'none' } } });
  expect(run(r).volumeUL).toBeNull();
  if (r.densitySelection.kind !== 'inventory') throw new Error('fixture');
  const c = { compositionReview: 'compatible' as const, evidence: 'fixture confirmed actual composition', acceptUncorrectedReference: true, conflictReason: null };
  const chosen = { ...r, densitySelection: { ...r.densitySelection, request: { kind: 'reference' as const, referenceId: 'd', confirmation: c } } };
  expect(run(chosen).volumeUL).not.toBeNull(); expect(run(chosen).warnings.join('')).toContain('未温度修正');
  expect(densityFor(chosen).statusText).toBe('通用参考 · fixture density · 用户录入 · 未核验');
  expect(run({ ...chosen, inventoryItemId: 'wrong-bottle' }).volumeUL).toBeNull();
  const mismatch = { ...chosen, densitySelection: { ...chosen.densitySelection, request: { kind: 'reference' as const, referenceId: 'd', confirmation: { ...c, compositionReview: 'mismatch' as const } } } };
  expect(run(mismatch).volumeUL).toBeNull();
  const unknown = { ...chosen, densitySelection: { ...chosen.densitySelection, context: { ...ctx, references: [{ ...ctx.references[0]!, compositionCondition: null }] } } };
  expect(run(unknown).volumeUL).toBeNull();
});
test.each([0, -1, NaN, Infinity, null])('非法MW %j及非法eq清旧结果', mw => { expect(run(row('a', { mw })).massMg).toBeNull(); expect(run(row('a', { eq: 0 })).mmol).toBeNull(); });
test('核心精度到显示层才格式化，合法小量不显示为假零', () => {
  const r = run(row('a', { eq: 1.05, purity: 99 }));
  expect(amountQuantity(r.mmol)?.unit).toBe('毫摩尔'); expect(massQuantity(r.massMg, false)?.value).toBe(r.massMg!.toFixed(2));
  expect(massQuantity(1250, true)).toEqual({ value: '1.25', unit: '克' }); expect(volumeQuantity(1500, true)).toEqual({ value: '1.5', unit: '毫升' });
  expect(Number(amountQuantity(Number.MIN_VALUE)?.value)).toBeGreaterThan(0);
  for (const text of ['', 'bad', 'Infinity', 'NaN', '0x10']) expect(parseNumber(text)).toBeNull();
  expect(parseNumber('1.05')).toBe(1.05);
});
test('无输入写入，极值结果错误不生成Infinity', () => {
  const rows = [base(), row('a', { mw: Number.MAX_VALUE, eq: Number.MAX_VALUE })];
  rows.forEach(Object.freeze); Object.freeze(rows); const before = structuredClone(rows);
  const r = calculateWorkbench(rows, 'base'); expect(r.get('a')!.massMg).toBeNull(); expect(rows).toStrictEqual(before);
  const n = amountFromMass({ value: 100, unit: 'mg' }, { kind: 'average', value: 200, unit: 'g/mol' }); expect(n.status).toBe('success');
});

test.each([null, 0, -1])('目标MW=%j不影响mmol，质量/体积均严格拒绝并保留MW错误', mw => {
  for (const mode of ['mass', 'volume'] as const) {
    const r = run(row('a', { mw, eq: 2.5, mode, density: 0.8 }));
    expect(r.mmol).toBeCloseTo(1.25, 14);
    expect(r.massMg).toBeNull(); expect(r.volumeUL).toBeNull(); expect(r.theoreticalMassMg).toBeNull();
    expect(r.issue).toContain('averageMolarMass');
  }
});

test.each([null, 0, -1, NaN, Infinity])('基准eq=%j保留独立实际mmol且禁止相对eq推算', eq => {
  const rows = [row('base', { eq, actualMassMg: 125, purity: 80 }), row('a', { eq: 2.5 })];
  const before = structuredClone(rows), r = calculateWorkbench(rows, 'base');
  expect(r.get('base')!.mmol).toBeCloseTo(0.5, 14);
  expect(r.get('base')!.actualMmol).toBeCloseTo(0.5, 14);
  expect(r.get('base')!.issue).toContain('baseEquivalents');
  expect(r.get('a')!.mmol).toBeNull(); expect(r.get('a')!.massMg).toBeNull(); expect(r.get('a')!.volumeUL).toBeNull();
  expect(r.get('a')!.issue).toContain('baseEquivalents'); expect(rows).toStrictEqual(before);
});

test('MW恢复后质量正确重算；基准MW无效仍不能取得实际mmol', () => {
  const target = row('a', { eq: 1.05, mw: null, purity: 99 });
  expect(run(target).mmol).toBeCloseTo(0.525, 14);
  const restored = run({ ...target, mw: 100 });
  expect(restored.massMg).toBeCloseTo(52.5 / 0.99, 12); expect(restored.issue).toBeNull();
  const r = calculateWorkbench([{ ...base(), mw: 0 }, row('a')], 'base');
  expect(r.get('base')!.mmol).toBeNull(); expect(r.get('a')!.mmol).toBeNull();
});

test('有纯度数值但指标未确认时只保留目标 mmol', () => {
  const r = run(row('a', { purityKind: 'unknown', purity: 99 }));
  expect(r).toMatchObject({ mmol: 0.5, massMg: null, volumeUL: null, purityAssumption: null, issue: '纯度指标未确认，请选择指标类型' });
});

test.each(['mass', 'volume'] as const)('空纯度基准在 %s 模式按 100%% 回推有效量', mode => {
  const rows = [row('base', { mode, purity: null, actualMassMg: 100, actualVolumeUL: 125, density: 0.8 }), row('a')];
  const result = calculateWorkbench(rows, 'base');
  expect(result.get('base')).toMatchObject({ mmol: 0.5, actualMmol: 0.5, purityAssumption: 'missing' });
  expect(result.get('a')).toMatchObject({ mmol: 0.5, massMg: 100, purityAssumption: null });
});

test('目标空纯度只在 MW 和密度各自有效时输出质量和体积', () => {
  const r = row('a', { mode: 'volume', purity: null, density: 0.8, rawInputs: { purity: '  ' } });
  expect(run(r)).toMatchObject({ massMg: 100, volumeUL: 125, issue: null, purityAssumption: 'missing' });
  const withoutDensity = run({ ...r, density: null });
  expect(withoutDensity).toMatchObject({ massMg: 100, volumeUL: null });
  expect(withoutDensity.issue).toContain('密度');
  const withoutMw = run({ ...r, mw: null });
  expect(withoutMw).toMatchObject({ mmol: 0.5, massMg: null, volumeUL: null });
  expect(withoutMw.issue).toContain('averageMolarMass');
});

test('截图数值从未舍入的基准 mmol 计算计划质量，空值保持原样', () => {
  const rows = [row('base', { mw: 198, actualMassMg: 1000 }),
    row('a', { mw: 201, eq: 1.1, purity: null, purityKind: 'unknown', rawInputs: { purity: '' } }),
    row('b', { mw: 101, eq: 1.5, purity: null })];
  const before = structuredClone(rows);
  const result = calculateWorkbench(rows, 'base');
  expect(result.get('base')).toMatchObject({ mmol: 1000 / 198, purityAssumption: null });
  for (const [id, eq, mw, display] of [['a', 1.1, 201, '1116.67'], ['b', 1.5, 101, '765.15']] as const) {
    const target = result.get(id)!;
    expect(target).toMatchObject({ purityAssumption: 'missing', issue: null });
    expect(target.mmol).toBeCloseTo(1000 / 198 * eq, 14);
    expect(target.massMg).toBeCloseTo(1000 / 198 * eq * mw, 12);
    expect(massQuantity(target.massMg, false)?.value).toBe(display);
  }
  expect(rows).toStrictEqual(before);
});

test('密度文案区分未提供、合法手填与非法值，不推温度/来源', () => {
  expect(densityFor(row('a')).statusText).toBe('未提供密度');
  expect(densityFor(row('a', { density: 0.726 })).statusText).toBe('手动输入 · 未核验');
  expect(densityFor(row('a', { density: 0 })).statusText).toBe('密度数值无效');
});
