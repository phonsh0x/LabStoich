import { calculateYield } from '../calculator/yield';
import { validSolution, type CommercialSolution } from '../calculator/commercial-solution';
import { exact } from './reaction-plan';
import type { Experiment } from './experiment';

export interface YieldReactantSnapshot {
  rowId: string;
  name: string;
  formula: string;
  identity: string;
  mw: number | null;
  effectiveMmol: number | null;
  coefficient: number;
  calculationBasis: string;
  dose: { value: number; unit: 'mg' | 'g' | 'mmol' | 'uL'; massPurityPercent: number | null } | null;
  solution: CommercialSolution | null;
}
export interface YieldSetup {
  basis: 'actual' | 'plan' | 'manual';
  reactants: YieldReactantSnapshot[];
  productCoefficient: number;
  productSource: string;
}

function validDose(value: unknown) {
  return value === null || exact(value, ['value', 'unit', 'massPurityPercent']) && positive(value.value)
    && (value.unit === 'mg' || value.unit === 'g' || value.unit === 'mmol' || value.unit === 'uL')
    && (value.massPurityPercent === null || positive(value.massPurityPercent) && value.massPurityPercent <= 100);
}

function positive(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}
const shortText = (value: unknown): value is string => typeof value === 'string' && value.length <= 1024;

export function validYieldSetup(value: unknown): value is YieldSetup {
  if (!exact(value, ['basis', 'reactants', 'productCoefficient', 'productSource'])
    || (value.basis !== 'actual' && value.basis !== 'plan' && value.basis !== 'manual') || !positive(value.productCoefficient)
    || !shortText(value.productSource) || !Array.isArray(value.reactants) || !value.reactants.length || value.reactants.length > 100) return false;
  const ids = new Set<string>();
  for (const r of value.reactants) {
    if (!exact(r, ['rowId', 'name', 'formula', 'identity', 'mw', 'effectiveMmol', 'coefficient', 'calculationBasis', 'dose', 'solution'])
      || !shortText(r.rowId) || !r.rowId.trim() || ids.has(r.rowId) || !shortText(r.name)
      || !shortText(r.formula) || !shortText(r.identity) || !shortText(r.calculationBasis)
      || (r.mw !== null && !positive(r.mw)) || (r.effectiveMmol !== null && !positive(r.effectiveMmol))
      || !validDose(r.dose) || !positive(r.coefficient) || (r.solution !== null && !validSolution(r.solution))) return false;
    ids.add(r.rowId);
  }
  return true;
}

export function recordedYield(experiment: Experiment) {
  const setup = experiment.yieldSetup;
  if (!setup) throw new Error('请确认自动产率的投料基准与化学计量关系');
  const reactants = setup.reactants.map(reactant => {
    if (reactant.effectiveMmol === null) throw new Error('请为本次反应重新确认实际或计划用量');
    return { id: reactant.rowId, coefficient: reactant.coefficient,
      amount: { unit: 'mmol' as const, value: reactant.effectiveMmol } };
  });
  const amount = experiment.productMass !== undefined ? { unit: 'mg' as const, value: Number(experiment.productMass) }
    : experiment.automaticProductMmol !== undefined ? { unit: 'mmol' as const, value: Number(experiment.automaticProductMmol) } : undefined;
  return calculateYield(reactants, { coefficient: setup.productCoefficient,
    mw: experiment.productMw === undefined ? undefined : Number(experiment.productMw), amount,
    purityPercent: experiment.productMassPurity === undefined ? undefined : Number(experiment.productMassPurity) });
}

export const yieldBasisLabels = { actual: '已确认实际投料', plan: '计划投料估算', manual: '独立计算器确认投料' } as const;

export function yieldResultText(result: ReturnType<typeof calculateYield>, basis?: YieldSetup['basis']) {
  const show = (n: number | null, unit: string) => n === null ? '待填写' : `${Number(n.toPrecision(8))} ${unit}`;
  return [basis ? yieldBasisLabels[basis] : '', `理论产物：${show(result.theoreticalMmol, 'mmol')} · ${show(result.theoreticalMassMg, 'mg')}`,
    `实际产物：${show(result.actualMmol, 'mmol')}`, `分离产率：${show(result.rawPercent, '%')}`,
    ...(result.correctedPercent === null ? [] : [`纯度校正产率：${show(result.correctedPercent, '%')}`]),
    ...(result.over100 ? ['产率超过 100%。请核查残留溶剂、含水量、杂质、盐型、化学计量、摩尔质量和投料。'] : []),
  ].filter(Boolean).join('\n');
}
