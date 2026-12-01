import { validRecipeUses, type RecipeUse } from './recipes';
import { validYieldSetup, type YieldSetup } from './yield-record';
import { validRouteExperimentSnapshot, type RouteExperimentSnapshot } from './structure-route';

export const reactionStatuses = ['草稿', '计划中', '进行中', '已完成', '已终止'] as const;
export const experimentLabels = {
  number: '实验编号', date: '实验日期', purpose: '反应目的',
  plannedTemperature: '计划温度（含单位）', plannedTime: '计划时长（含单位）',
  plannedSolvent: '计划溶剂', plannedAtmosphere: '计划气氛', plannedNotes: '计划搅拌及其他条件',
  actualTemperature: '实际温度（含单位）', actualTime: '实际时长（含单位）',
  actualSolvent: '实际溶剂', actualAtmosphere: '实际气氛', actualNotes: '实际搅拌及其他条件',
  observations: '实验现象', monitoring: '反应监测', workup: '后处理', purification: '纯化方法',
  notes: '实验备注', product: '产物名称', formula: '产物分子式', productMw: '产物平均摩尔质量（g/mol）',
  productMass: '实际产物质量（mg）', productAmount: '实际产物量（mmol）', theoreticalYield: '理论产物量（mmol）',
  productMassPurity: '产物质量纯度（%，仅自动产率校正）',
  automaticProductMmol: '实际产物量（mmol，自动产率的替代输入）',
  yield: '实际产率（%，手动记录）', yieldBasis: '产率依据（参考底物及化学计量关系）', appearance: '产物状态与外观',
} as const;
export type ExperimentField = keyof typeof experimentLabels;
export type Experiment = Partial<Record<ExperimentField, string>> & { status?: typeof reactionStatuses[number]; yieldSetup?: YieldSetup; recipeUses?: RecipeUse[]; routeSnapshot?: RouteExperimentSnapshot };
export const experimentFields = Object.keys(experimentLabels) as ExperimentField[];
export const reusableFields = ['purpose', 'plannedTemperature', 'plannedTime', 'plannedSolvent', 'plannedAtmosphere', 'plannedNotes'] as const;
export const numericExperimentFields = new Set<ExperimentField>(['productMw', 'productMass', 'productAmount', 'theoreticalYield', 'yield', 'productMassPurity', 'automaticProductMmol']);

function validDate(input: string): boolean {
  const milliseconds = Date.parse(input);
  return /^\d{4}-\d{2}-\d{2}$/.test(input) && Number.isFinite(milliseconds)
    && new Date(milliseconds).toISOString().slice(0, 10) === input;
}

export function validExperiment(value: unknown): value is Experiment {
  if (value === null || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const fields = value as Experiment;
  if (fields.yieldSetup && fields.productMass !== undefined && fields.automaticProductMmol !== undefined) return false;
  if (typeof fields.yield === 'string' && fields.yield.trim()
    && (typeof fields.yieldBasis !== 'string' || !fields.yieldBasis.trim())) return false;
  return Object.entries(value).every(([key, input]) => {
    if (key === 'recipeUses') return validRecipeUses(input);
    if (key === 'yieldSetup') return validYieldSetup(input);
    if (key === 'routeSnapshot') return validRouteExperimentSnapshot(input);
    if (key === 'status') return reactionStatuses.some(status => status === input);
    if (!Object.hasOwn(experimentLabels, key) || typeof input !== 'string' || input.length > 8192) return false;
    if (key === 'date') return validDate(input);
    if (!numericExperimentFields.has(key as ExperimentField)) return true;
    return /^(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/.test(input)
      && Number.isFinite(Number(input)) && (key !== 'productMw' || Number(input) > 0)
      && (key !== 'productMassPurity' || Number(input) > 0 && Number(input) <= 100);
  });
}

export function reusableExperiment(experiment: Experiment): Experiment {
  const result: Experiment = {};
  for (const key of reusableFields) if (experiment[key] !== undefined) result[key] = experiment[key];
  if (experiment.recipeUses) result.recipeUses = structuredClone(experiment.recipeUses);
  if (experiment.yieldSetup) {
    const reuse = structuredClone(experiment.yieldSetup);
    for (const reactant of reuse.reactants) { reactant.effectiveMmol = null; reactant.calculationBasis = ''; reactant.dose = null; }
    result.yieldSetup = reuse;
    for (const key of ['product', 'formula', 'productMw'] as const) if (experiment[key] !== undefined) result[key] = experiment[key];
  }
  return result;
}
