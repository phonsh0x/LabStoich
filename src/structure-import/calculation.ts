import { amountFromEquivalents } from '../calculator/calculate-amounts';
import { massFromAmount } from '../calculator/mass-amount';
import { calculateYield, effectiveReactantMmol } from '../calculator/yield';
import type { YieldAmount, YieldMaterial } from '../calculator/yield';
import { quantitativeRole } from './session';
import type { StructureImportSession } from './session';

export interface MaterialInput { id: string; coefficient: number; actual: YieldAmount; purity?: number | undefined }
export interface CalculationInput {
  stepId: string; referenceId: string; materials: readonly MaterialInput[]; productCoefficient: number;
}
export function prepareCalculation(session: StructureImportSession, input: CalculationInput) {
  const step = session.step(input.stepId);
  if (step.relation !== 'confirmed') throw new Error('请先确认步骤关系与参与角色');
  const quantitative = Object.entries(step.roles).filter(([, role]) => quantitativeRole(role)).map(([id]) => id);
  const ids = new Set(input.materials.map(item => item.id));
  if (quantitative.length !== ids.size || ids.size !== input.materials.length || !quantitative.every(id => ids.has(id))
    || !ids.has(input.referenceId)) throw new Error('请指定参考底物，并填写全部已确认计量反应物。');
  const target = session.calculationMaterial(Object.keys(step.roles).find(id => step.roles[id] === 'target') ?? '');
  const doses = input.materials.map(item => {
    const { material } = session.materialForStep(step.id, item.id);
    const yieldMaterial: YieldMaterial = { id: item.id, coefficient: item.coefficient, amount: { ...item.actual },
      mw: material.mw, purityPercent: item.purity };
    return { material, yieldMaterial, effectiveMmol: effectiveReactantMmol(yieldMaterial) };
  });
  const reference = doses.find(item => item.material.id === input.referenceId)!;
  const rows = doses.map(item => {
    const planned = amountFromEquivalents(reference.effectiveMmol, reference.yieldMaterial.coefficient, item.yieldMaterial.coefficient);
    if (planned.status !== 'success') throw new Error('投料预览的计量参数无效');
    const mass = massFromAmount(planned.amount.value, { kind: 'average', unit: 'g/mol', value: item.material.mw }, 'mg');
    if (mass.status !== 'success') throw new Error('投料预览质量超出范围');
    return { ...item.material, coefficient: item.yieldMaterial.coefficient, actualMmol: item.effectiveMmol,
      plannedMmol: planned.amount.value, plannedPureMg: mass.mass.value };
  });
  const reactants = doses.map(item => item.yieldMaterial);
  const product = { coefficient: input.productCoefficient, mw: target.mw };
  const theoretical = calculateYield(reactants, product);
  const revision = session.revision;
  return { revision, target, rows, theoretical,
    isolatedYield: (massMg: number) => {
      if (session.revision !== revision) throw new Error('材料或步骤已变更，请重新确认计算依据。');
      return calculateYield(reactants, { ...product, amount: { value: massMg, unit: 'mg' } });
    } };
}
export type ReadOnlyCalculation = ReturnType<typeof prepareCalculation>;
