import { describe, expect, it } from 'vitest';
import { formulaDifference, formulaProperties } from '../../src/chemistry/formula';
import { customIon, ionPresets, massDeviation, neutralMass, permanentIonMz, theoreticalMz } from '../../src/chemistry/mass-spectrum';
import { calculateYield } from '../../src/calculator/yield';
import { convertConcentration, dilution, dilutionSeries, mixVolumes, prepareSolution } from '../../src/calculator/solution-tools';
import { solutionDose, type CommercialSolution } from '../../src/calculator/commercial-solution';
import { ratio } from '../../src/calculator/quantities';
import { calculateWorkbench, effectiveActual } from '../../src/ui/calculation';
import { copyPlanDraft } from '../../src/ui/reaction-copy';
import { recordedYield, type YieldSetup } from '../../src/history/yield-record';
import { reusableExperiment } from '../../src/history/experiment';
import { initialWorkspace } from '../../src/history/workspace';
import { createBackup } from '../../src/storage/backup';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import { emptyArchive, fullBackupFixture } from '../storage/full-backup-fixtures';

describe('分子式和质谱', () => {
  it.each([
    ['C20H24N2O4', 356.422], ['C67H80FN9O18', 1318.42], ['CuSO4·5H2O', 249.677],
    ['Ca(NO3)2', 164.086], ['C6H12O6', 180.156], ['C6D6', 84.15061066872], ['K4[Fe(CN)6]', 368.345],
    ['(Ca(NO3)2)2', 328.172], ['H₂O', 18.015], ['C2H7N·HCl', 81.543],
  ])('%s 的平均摩尔质量', (formula, result) => {
    expect(formulaProperties(formula).average).toBeCloseTo(result, 7);
  });
  it.each(['', 'H0', 'H6.0H', 'C01', 'NH4+', 'CuSO4·', 'Ca(NO3]2', 'C2  H6', '2H2O', 'EtOH', 'C(R)3', '[99C]', '¹³CH4', 'H1000000001', '((H)1000000)1000000'])('拒绝 %s', formula => {
    expect(() => formulaProperties(formula)).toThrow();
  });
  it('采用代表同位素和明确标记，不补造标准原子量', () => {
    const water = formulaProperties('H2O');
    expect(water.exact).toBeCloseTo(18.01056468403, 11);
    expect(water.atoms[0]!.percent).toBeCloseTo(11.190674438, 7);
    expect(formulaProperties('[13C]2H4').exact).toBeCloseTo(30.03800979906, 10);
    expect(formulaProperties('Tc').average).toBeNull();
    expect(formulaProperties('Tc').exact).toBeNull();
    expect(formulaProperties('[99Tc]').exact).toBeCloseTo(98.9062508, 5);
  });
  it('依据中性质量计算多电荷、多聚体和不同正负加合物', () => {
    expect(theoreticalMz(500, ionPresets['[M+H]+']).mz).toBeCloseTo(501.00727646658, 10);
    expect(theoreticalMz(500, ionPresets['[M+3H]3+']).mz).toBeCloseTo(167.67394313325, 10);
    expect(theoreticalMz(500, ionPresets['[M+Na]+']).mz).toBeCloseTo(522.98922070209, 10);
    expect(theoreticalMz(500, ionPresets['[2M+H]+']).mz).toBeCloseTo(1001.00727646658, 10);
    expect(theoreticalMz(500, ionPresets['[M-2H]2-']).mz).toBeCloseTo(248.99272353342, 10);
    expect(theoreticalMz(500, ionPresets['[M+Cl]-']).mz).toBeCloseTo(534.96940126191, 10);
    expect(neutralMass(522.98922070209, ionPresets['[M+Na]+'])).toBeCloseTo(500, 9);
    expect(neutralMass(248.99272353342, ionPresets['[M-2H]2-'])).toBeCloseTo(500, 9);
    expect(theoreticalMz(500, customIon(2, 4)).mz).toBeCloseTo(249.99945142009, 10);
    expect(permanentIonMz(600, -3)).toBe(200);
    expect(() => permanentIonMz(600, 0)).toThrow();
  });
  it('偏差有独立绝对值和参考阈值，按中性分子组成作差', () => {
    const error = massDeviation(500, 499.995, 9.9);
    expect(error.absolute).toBeCloseTo(0.005, 10);
    expect(error.ppm).toBeCloseTo(-10, 8);
    expect(error.within).toBe(false);
    expect(formulaDifference('C2H6O', 'C2H4O').atoms).toEqual([['H', -2]]);
    expect(formulaDifference('C2H6O', 'C2H4O').exact).toBeCloseTo(-2.01565006446, 10);
    expect(() => neutralMass(0.5, ionPresets['[M+H]+'])).toThrow();
  });
});

describe('产率', () => {
  const ref = { id: 'synthetic-a', coefficient: 2, mw: 100, amount: { unit: 'mg' as const, value: 200 }, purityPercent: 75 };
  const other = { id: 'synthetic-b', coefficient: 1, amount: { unit: 'mmol' as const, value: 0.75 } };
  it('按计量确定并列基准，保留未修正、超百与质量纯度修正', () => {
    const result = calculateYield([ref, other], { coefficient: 3, mw: 200, amount: { unit: 'g', value: 0.5 }, purityPercent: 90 });
    expect(result.limitingIds).toEqual(['synthetic-a', 'synthetic-b']);
    expect(result.theoreticalMmol).toBe(2.25);
    expect(result.theoreticalMassMg).toBe(450);
    expect(result.actualMmol).toBe(2.5);
    expect(result.rawPercent).toBeCloseTo(111.11111111, 7);
    expect(result.correctedPercent).toBe(100);
    expect(result.over100).toBe(true);
  });
  it('mmol 和零收得量，无需摩尔质量得出摩尔产率', () => {
    const product = { coefficient: 1, amount: { unit: 'mmol' as const, value: 0 } };
    expect(calculateYield([other], product)).toMatchObject({ actualMmol: 0, rawPercent: 0, theoreticalMassMg: null });
    expect(() => calculateYield([other], { ...product, purityPercent: 90 })).toThrow();
    expect(() => calculateYield([{ ...other, purityPercent: 80 }], product)).toThrow();
  });
  it.each([Infinity, NaN, 0, -1])('拒绝系数 %s', coefficient => {
    expect(() => calculateYield([{ ...ref, coefficient }], { coefficient: 1 })).toThrow();
  });
  it('实验记录复用同一计算并在复用时清除历史实测量', () => {
    const setup: YieldSetup = { basis: 'actual', productCoefficient: 1, productSource: '合成来源',
      reactants: [{ rowId: ref.id, coefficient: 2, effectiveMmol: 1.5, formula: '', identity: '', name: '合成原料',
        mw: 100, calculationBasis: '合成记录：200 mg，75%', dose: { value: 200, unit: 'mg', massPurityPercent: 75 }, solution: null }] };
    const experiment = { yieldSetup: setup, productMw: '200', productMass: '120', yield: '77', yieldBasis: '人工记录' };
    expect(recordedYield(experiment)).toEqual(calculateYield([ref], { coefficient: 1, mw: 200, amount: { value: 120, unit: 'mg' } }));
    const copy = reusableExperiment(experiment);
    expect(copy.productMw).toBe('200');
    expect(copy.productMass).toBeUndefined();
    expect(copy.yield).toBeUndefined();
    expect(copy.yieldSetup?.reactants[0]?.effectiveMmol).toBeNull();
    expect(setup.reactants[0]!.effectiveMmol).toBe(1.5);
  });
});

describe('配制、稀释和商品溶液', () => {
  it('浓度单位转换兼顾计量及适用物性条件', () => {
    expect(convertConcentration({ value: 20, unit: 'mM' }, 'mg/mL', { mw: 100 })).toBe(2);
    expect(convertConcentration({ value: 20, unit: 'μg/mL' }, 'ng/mL')).toBeCloseTo(20000, 7);
    expect(convertConcentration({ value: 10, unit: '% w/w' }, 'g/L', { solutionDensity: 1.2 })).toBe(120);
    expect(convertConcentration({ value: 10, unit: '% v/v' }, '% w/v', { soluteDensity: 0.8 })).toBe(8);
    expect(() => convertConcentration({ value: 10, unit: '% w/w' }, 'mg/mL')).toThrow();
    expect(() => convertConcentration({ value: 10, unit: 'mM' }, 'mg/mL')).toThrow();
  });
  it('定容所需纯质量、称取量与液体量分开，并可反算', () => {
    const ctx = { mw: 100 };
    const result = prepareSolution({ concentration: { value: 20, unit: 'mM' }, volumeMl: 100 }, 'mM', ctx, 80, 1.25);
    expect(result).toMatchObject({ concentration: 20, finalMl: 100, pureMassMg: 200, massMg: 250, reagentMl: 0.2 });
    expect(prepareSolution({ volumeMl: 100, massMg: 250 }, 'mM', ctx, 80).concentration).toBe(20);
    expect(prepareSolution({ concentration: { value: 20, unit: 'mM' }, massMg: 250 }, 'mM', ctx, 80).finalMl).toBe(100);
  });
  it('普通稀释求解缺项并拒绝矛盾，反算获同一结果', () => {
    expect(dilution(100, 20, undefined, 50)).toEqual({ stock: 100, target: 20, factor: 5, finalMl: 50, takeMl: 10 });
    expect(dilution(undefined, 20, 10, 50).stock).toBe(100);
    expect(dilution(100, undefined, 10, 50).target).toBe(20);
    expect(dilution(100, 20, 10, undefined).finalMl).toBe(50);
    expect(() => dilution(20, 100, undefined, 50)).toThrow();
    expect(() => dilution(100, 20, 12, 50)).toThrow();
  });
  it('倒推连续稀释消耗，三份各留 1 mL', () => {
    const rows = dilutionSeries(100, [50, 25, 12.5], 1, true, 0.6);
    expect(rows.map(({ takeMl, finalMl, remainingMl, belowMinimum }) => [takeMl, finalMl, remainingMl, belowMinimum]))
      .toEqual([[0.875, 1.75, 1, false], [0.75, 1.5, 1, false], [0.5, 1, 1, true]]);
    expect(dilutionSeries(100, [25, 50], 1, false).map(r => r.takeMl)).toEqual([0.25, 0.5]);
    expect(() => dilutionSeries(100, [25, 50], 1, true)).toThrow();
  });
  it('预混体积进行比例分配，核对百分比和有限范围', () => {
    expect(mixVolumes(100, [{ name: 'A', part: 1 }, { name: 'B', part: 3 }], false).map(r => r.volumeMl)).toEqual([25, 75]);
    expect(() => mixVolumes(100, [{ name: 'A', part: 25 }, { name: 'B', part: 50 }], true)).toThrow();
    expect(ratio([Number.MAX_VALUE, 10], [10])).toBe(Number.MAX_VALUE);
    expect(() => ratio([Number.MIN_VALUE], [2])).toThrow();
  });
  const solution: CommercialSolution = { concentration: 20, unit: '% w/w', density: null, source: '合成瓶签' };
  it('质量分数与密度独立，支持双向且不补造体积', () => {
    expect(solutionDose(solution, 100, { unit: 'mmol', value: 2 })).toEqual({ mmol: 2, soluteMg: 200, massMg: 1000, volumeUL: null });
    expect(() => solutionDose(solution, 100, { unit: 'uL', value: 500 })).toThrow();
    expect(solutionDose({ ...solution, density: 1.25 }, 100, { unit: 'uL', value: 800 }).mmol).toBe(2);
    expect(solutionDose({ ...solution, unit: 'g/L', concentration: 100 }, 200, { unit: 'uL', value: 500 }).mmol).toBe(0.25);
  });
  it('工作台按瓶签得实际与计划有效量，无重复纯度校正', () => {
    const base = fullBackupFixture().reaction.reagents[0]!;
    const row = { ...base, solution, mode: 'mass' as const, mw: 100, actualMassMg: 1000, purityKind: 'mass-percent' as const, purity: 50, rawInputs: {} };
    expect(effectiveActual(row).value).toBe(2);
    expect(calculateWorkbench([row], row.id, undefined, { baseline: { value: 3, unit: 'mmol' }, fixed: [] }).get(row.id))
      .toMatchObject({ mmol: 3, actualMmol: 2, massMg: 1500, purityAssumption: null });
  });

  it('商品溶液版本化草稿支持完整备份、仅反应备份与计划复制', async () => {
    const fixture = fullBackupFixture(emptyArchive);
    const draft = { ...fixture.reaction, schemaVersion: 4 as const, reagents: fixture.reaction.reagents.map((r, i) => i === 0 ? { ...r, solution } : r) };
    const workspace = initialWorkspace(draft, draft.updatedAt);
    const old = JSON.parse((await encodeFullBackup({ ...fixture, workspace: initialWorkspace(fixture.reaction, draft.updatedAt) })).json);
    expect(old.formatVersion).toBe(5);
    const backup = await encodeFullBackup({ ...fixture, reaction: draft, workspace });
    expect(JSON.parse(backup.json).formatVersion).toBe(7);
    expect((await parseWorkbenchBackup(backup.json)).data.reaction).toEqual(draft);
    expect(createBackup(draft, fixture.layout).formatVersion).toBe(8);
    expect(copyPlanDraft(draft).reagents[0]).toMatchObject({ solution, actualMassMg: null, actualVolumeUL: null });
    expect(() => createBackup({ ...draft, schemaVersion: 3 }, fixture.layout)).toThrow();
  });
});
