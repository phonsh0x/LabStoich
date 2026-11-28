import { massFraction, quantity, ratio } from './quantities';
import { amountFromMass, massFromAmount } from './mass-amount';
import { effectiveAmountFromWeighedMass } from './purity';

export type YieldAmount = { unit: 'mmol' | 'mg' | 'g'; value: number };
export interface YieldMaterial {
  id: string;
  coefficient: number;
  mw?: number | undefined;
  amount?: YieldAmount | undefined;
  purityPercent?: number | undefined;
}

function molarMass(mw: number | undefined) {
  return { kind: 'average' as const, unit: 'g/mol' as const, value: quantity(mw, '平均摩尔质量') };
}
function mmol(material: YieldMaterial, correct: boolean): number {
  const amount = material.amount;
  if (!amount) throw new Error('请填写投料或产物用量');
  quantity(amount.value, '用量', true);
  if (amount.unit === 'mmol') {
    if (correct && material.purityPercent !== undefined) throw new Error('直接输入的原料 mmol 应为有效量，请清空质量纯度');
    return amount.value;
  }
  const mw = molarMass(material.mw);
  if (correct && material.purityPercent !== undefined) {
    massFraction(material.purityPercent);
    const result = effectiveAmountFromWeighedMass(amount, mw, material.purityPercent);
    if (result.status === 'success') return result.effectiveAmount.value;
  } else {
    const result = amountFromMass(amount, mw);
    if (result.status === 'success') return result.amount.value;
  }
  throw new Error('质量与物质的量无法在数值范围内换算');
}

export function effectiveReactantMmol(material: YieldMaterial): number {
  return quantity(mmol(material, true), '有效投料量');
}

export function calculateYield(reactants: readonly YieldMaterial[], product: Omit<YieldMaterial, 'id'>) {
  if (!reactants.length || new Set(reactants.map(r => r.id)).size !== reactants.length
    || reactants.some(r => !r.id.trim())) throw new Error('请选择有效且唯一的计量反应物');
  const extents = reactants.map(r => ({ id: r.id, extent: ratio([effectiveReactantMmol(r)], [quantity(r.coefficient, '原料系数')]) }));
  const extent = Math.min(...extents.map(r => r.extent));
  const limitingIds = extents.filter(r => r.extent === extent || (r.extent - extent) / r.extent <= 8 * Number.EPSILON).map(r => r.id);
  const theoreticalMmol = ratio([extent, quantity(product.coefficient, '产物系数')]);
  const mass = product.mw === undefined ? null : massFromAmount(theoreticalMmol, molarMass(product.mw), 'mg');
  if (mass?.status === 'error') throw new Error('理论质量超出可表示范围');
  const theoreticalMassMg = mass?.mass.value ?? null;
  const actualMmol = product.amount === undefined ? null : mmol({ ...product, id: 'product' }, false);
  const rawPercent = actualMmol === null ? null : ratio([actualMmol, 100], [theoreticalMmol]);
  const fraction = product.purityPercent === undefined ? null : massFraction(product.purityPercent);
  if (fraction !== null && product.amount?.unit === 'mmol') throw new Error('mmol 输入不适用质量纯度修正');
  const correctedPercent = actualMmol === null || fraction === null ? null : ratio([actualMmol, fraction, 100], [theoreticalMmol]);
  return { limitingIds, theoreticalMmol, theoreticalMassMg, actualMmol, rawPercent, correctedPercent,
    over100: rawPercent !== null && rawPercent > 100 };
}
