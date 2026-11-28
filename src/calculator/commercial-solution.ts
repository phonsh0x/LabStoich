import { amountFromMass, massFromAmount } from './mass-amount';
import { massFromVolume, volumeFromMass } from './density';
import { quantity, ratio } from './quantities';
import { exact } from '../history/reaction-plan';

export const solutionUnits = { 'mol/L': 'mol/L', 'g/L': 'g/L（等于 mg/mL）', '% w/w': '% w/w（质量百分比）' } as const;
export interface CommercialSolution {
  unit: keyof typeof solutionUnits;
  concentration: number;
  density: number | null;
  source: string;
}
type DoseUnit = 'mmol' | 'solute-mg' | 'mg' | 'uL';
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0;
export function validSolution(value: unknown): value is CommercialSolution {
  return exact(value, ['unit', 'concentration', 'density', 'source'])
    && typeof value.unit === 'string' && Object.hasOwn(solutionUnits, value.unit) && positive(value.concentration)
    && (value.unit !== '% w/w' || value.concentration <= 100) && (value.density === null || positive(value.density))
    && typeof value.source === 'string' && value.source.trim().length > 0 && value.source.length <= 1024;
}

export function solutionDose(spec: CommercialSolution, mw: number | null, input: { unit: DoseUnit; value: number }) {
  if (!validSolution(spec)) throw new Error('请输入有效的商品溶液浓度、适用密度与来源');
  const dose = quantity(input.value, '商品溶液用量', true);
  const molarMass = { kind: 'average' as const, unit: 'g/mol' as const, value: mw };
  const concentration = spec.concentration;
  const byWeight = spec.unit === '% w/w';
  let volumeUL = input.unit === 'uL' ? dose : null;
  let massMg = input.unit === 'mg' ? dose : null;
  let soluteMg = input.unit === 'solute-mg' ? dose : null;
  let mmol = input.unit === 'mmol' ? dose : null;
  const toMass = (volume: number) => {
    const result = massFromVolume({ unit: 'uL', value: volume }, spec.density, 'mg');
    if (result.status === 'error') throw new Error('溶液总质量换算需要适用的商品溶液密度及可表示的结果');
    return result.mass.value;
  };
  const toVolume = (mass: number) => {
    const result = volumeFromMass({ unit: 'mg', value: mass }, spec.density, 'uL');
    if (result.status === 'error') throw new Error('溶液体积换算需要适用的商品溶液密度及可表示的结果');
    return result.volume.value;
  };
  if (massMg !== null || volumeUL !== null) {
    if (byWeight) soluteMg = ratio([massMg ?? toMass(volumeUL!), concentration], [100]);
    else {
      const volume = volumeUL ?? toVolume(massMg!);
      if (spec.unit === 'mol/L') mmol = ratio([volume, concentration], [1000]);
      else soluteMg = ratio([volume, concentration], [1000]);
    }
  }
  if (soluteMg === null && mmol !== null && mw !== null) {
    const result = massFromAmount(mmol, molarMass, 'mg');
    if (result.status === 'error') throw new Error('有效溶质质量无法换算');
    soluteMg = result.mass.value;
  }
  if (mmol === null && soluteMg !== null && mw !== null) {
    const result = amountFromMass({ unit: 'mg', value: soluteMg }, molarMass);
    if (result.status === 'error') throw new Error('有效溶质 mmol 无法换算');
    mmol = result.amount.value;
  }
  if (byWeight && massMg === null && soluteMg !== null) massMg = ratio([soluteMg, 100], [concentration]);
  if (!byWeight && volumeUL === null) {
    const active = spec.unit === 'mol/L' ? mmol : soluteMg;
    if (active !== null) volumeUL = ratio([active, 1000], [concentration]);
  }
  if (massMg === null && volumeUL !== null && spec.density !== null) massMg = toMass(volumeUL);
  if (volumeUL === null && massMg !== null && spec.density !== null) volumeUL = toVolume(massMg);
  return { mmol, soluteMg, massMg, volumeUL };
}
