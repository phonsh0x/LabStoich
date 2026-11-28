import { quantity, ratio } from '../calculator/quantities';
import { formulaProperties } from './formula';
import { isotopeMasses } from './element-masses';

export const protonMassDa = 1.0072764665789;
export const electronMassDa = 0.0005485799090441;
export interface IonDefinition {
  readonly molecules: number;
  readonly charge: number;
  readonly massOffsetDa: number;
}
const proton = protonMassDa;
const sodium = isotopeMasses.Na![23]! - electronMassDa;
const potassium = isotopeMasses.K![39]! - electronMassDa;
const chloride = isotopeMasses.Cl![35]! + electronMassDa;
const hydrogen = isotopeMasses.H![1]!;
const nitrogen = isotopeMasses.N![14]!;
const oxygen = isotopeMasses.O![16]!;
const ion = (molecules: number, charge: number, massOffsetDa: number): IonDefinition => ({ molecules, charge, massOffsetDa });

export const ionPresets = {
  '[M+H]+': ion(1, 1, proton), '[M+Na]+': ion(1, 1, sodium), '[M+K]+': ion(1, 1, potassium),
  '[M+NH4]+': ion(1, 1, nitrogen + 4 * hydrogen - electronMassDa),
  '[M+2H]2+': ion(1, 2, 2 * proton), '[M+3H]3+': ion(1, 3, 3 * proton),
  '[M+H+Na]2+': ion(1, 2, proton + sodium), '[2M+H]+': ion(2, 1, proton), '[2M+Na]+': ion(2, 1, sodium),
  '[M-H]-': ion(1, -1, -proton), '[M-2H]2-': ion(1, -2, -2 * proton), '[M-3H]3-': ion(1, -3, -3 * proton),
  '[M+Cl]-': ion(1, -1, chloride), '[M+HCOO]-': ion(1, -1, 12 + hydrogen + 2 * oxygen + electronMassDa),
  '[M+CH3COO]-': ion(1, -1, 24 + 3 * hydrogen + 2 * oxygen + electronMassDa),
} satisfies Record<string, IonDefinition>;

function validateIon(definition: IonDefinition) {
  const { charge, molecules, massOffsetDa } = definition;
  if (!Number.isInteger(charge) || charge === 0 || Math.abs(charge) > 20) throw new Error('电荷必须为 ±1 至 ±20 的整数');
  if (!Number.isInteger(molecules) || molecules < 1 || molecules > 20) throw new Error('中性分子数量必须为 1 至 20 的整数');
  if (!Number.isFinite(massOffsetDa)) throw new Error('离子质量偏移无效');
}

export function customIon(molecules: number, charge: number, addedFormula = '', removedFormula = ''): IonDefinition {
  const exact = (formula: string) => !formula.trim() ? 0 : quantity(formulaProperties(formula).exact, '加减组分精确质量');
  const result = ion(molecules, charge, exact(addedFormula) - exact(removedFormula) - charge * electronMassDa);
  validateIon(result);
  return result;
}

export function theoreticalMz(neutralDa: number, definition: IonDefinition) {
  validateIon(definition);
  const ionDa = quantity(ratio([quantity(neutralDa, '中性单同位素质量'), definition.molecules]) + definition.massOffsetDa, '计算离子质量');
  return { ionDa, mz: ratio([ionDa], [Math.abs(definition.charge)]) };
}

export function neutralMass(mz: number, definition: IonDefinition): number {
  validateIon(definition);
  const combined = ratio([quantity(mz, '实测 m/z'), Math.abs(definition.charge)]) - definition.massOffsetDa;
  return ratio([quantity(combined, '反推中性质量')], [definition.molecules]);
}

export function permanentIonMz(ionDa: number, charge: number) {
  validateIon(ion(1, charge, 0));
  return ratio([quantity(ionDa, '已含电荷修正的离子质量')], [Math.abs(charge)]);
}

export function massDeviation(theoretical: number, measured: number, threshold?: number) {
  quantity(theoretical, '理论 m/z');
  quantity(measured, '实测 m/z');
  if (threshold !== undefined) quantity(threshold, 'ppm 阈值', true);
  const delta = measured - theoretical;
  const ppm = Math.sign(delta) * ratio([Math.abs(delta), 1_000_000], [theoretical]);
  return { theoretical, measured, delta, absolute: Math.abs(delta), ppm,
    within: threshold === undefined ? null : Math.abs(ppm) <= threshold };
}
