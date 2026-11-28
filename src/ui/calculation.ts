/** UI编辑数据→正式核心适配；不含化学公式、DOM或持久化。 */
import { solutionDose, type CommercialSolution } from '../calculator/commercial-solution';
import { amountFromEquivalents } from '../calculator/calculate-amounts';
import { massFromAmount, amountFromMass } from '../calculator/mass-amount';
import { weighingMassFromPureMass, effectiveAmountFromWeighedMass, resolveCalculationPurity } from '../calculator/purity';
import { massFromVolume, volumeFromMass } from '../calculator/density';
import { resolveInventoryDensity } from '../inventory/density-binding';
import type { InventoryDensityBinding, InventoryDensityContext, InventoryDensitySelectionRequest } from '../inventory/density-binding';
import type { CalculationError, CalculationPurityKind, CalculationPurityResult, PurityAssumption } from '../calculator/types';
import { isBlank, parseNumber } from './format';
import type { PlannedAmount, ReactionPlan } from '../history/reaction-plan';

export type UiDensitySelection = { readonly kind: 'manual' } | { readonly kind: 'inventory'; readonly binding: InventoryDensityBinding; readonly context: InventoryDensityContext; readonly request: InventoryDensitySelectionRequest };
export type UiPurityKind = Exclude<CalculationPurityKind, 'other'>;
export interface CalculationRowInput {
  readonly id: string;
  readonly inventoryItemId: string | null;
  readonly mw: number | null;
  readonly eq: number | null;
  readonly purity: number | null;
  readonly purityKind: UiPurityKind;
  readonly rawInputs?: Readonly<Record<string, string>>;
  readonly density: number | null;
  readonly densitySelection: UiDensitySelection;
  readonly temp: number | null;
  readonly solution?: CommercialSolution;
  readonly mode: 'mass' | 'volume';
  readonly actualMassMg: number | null;
  readonly actualVolumeUL: number | null;
}
export interface RowCalculation {
  readonly mmol: number | null; // 计划有效 mmol；未提供基准计划时由基准实际有效量推导。
  readonly actualMmol: number | null;
  readonly theoreticalMassMg: number | null;
  readonly massMg: number | null; // 计划实际称量（含本行纯度修正一次）
  readonly volumeUL: number | null;
  readonly purityAssumption: PurityAssumption | null;
  readonly issue: string | null;
  readonly warnings: readonly string[];
}
const empty = (issue: string): RowCalculation => ({ mmol: null, actualMmol: null, theoreticalMassMg: null, massMg: null, volumeUL: null, purityAssumption: null, issue, warnings: [] });
const mw = (row: CalculationRowInput) => ({ kind: 'average' as const, value: row.mw, unit: 'g/mol' as const });
const errorText = (errors: readonly CalculationError[]) => errors.map(e => `${e.path ?? e.field}：${({ required: '未填写', 'not-finite': '不是有限数值', 'out-of-range': '数值超出允许范围', 'numeric-overflow': '计算溢出', 'numeric-underflow': '非零结果下溢' } as Record<string, string>)[e.code] ?? e.code}`).join('；');
function purityFor(row: CalculationRowInput, confirmedMassPurityPercent: number | undefined): CalculationPurityResult {
  const raw = row.rawInputs?.purity;
  const percent = raw === undefined ? row.purity : isBlank(raw) ? null : parseNumber(raw) ?? raw;
  return resolveCalculationPurity(percent, row.purityKind, confirmedMassPurityPercent);
}
function purityErrorText(result: Extract<CalculationPurityResult, { status: 'error' }>): string {
  const code = result.errors[0].code;
  if (code === 'unconfirmed-purity-kind') return '纯度指标未确认，请选择指标类型';
  return code === 'invalid-type' ? '纯度数值无效' : `纯度：${errorText(result.errors)}`;
}
export function densityFor(row: CalculationRowInput): { value: number | null; issue: string | null; warnings: readonly string[]; statusText: string } {
  if (row.densitySelection.kind === 'inventory') {
    const s = row.densitySelection;
    if (row.inventoryItemId === null || row.inventoryItemId !== s.binding.inventoryItemId) return { value: null, issue: '库存密度关联与当前试剂行不一致，请重新选择库存记录', warnings: [], statusText: '库存密度关联无效' };
    const r = resolveInventoryDensity(s.binding, s.context, s.request);
    if (r.status !== 'resolved') return { value: null, issue: r.status === 'error' ? '库存密度关联或组成无效：' + r.errors.map(e => `${e.path}：${e.code}`).join('；') : `库存密度${({ missing: '未提供', 'selection-required': '待选择', 'confirmation-required': '待确认' })[r.status]}，请明确选择并确认组成适用性`, warnings: [], statusText: r.status === 'missing' ? '未提供密度' : r.status === 'error' ? '库存密度无效' : r.status === 'selection-required' ? '库存密度待选择' : '库存密度待确认' };
    const status = ({ 'external-verified': '已外部核实', 'formula-calculated': '按来源方法计算', 'user-input': '用户录入 · 未核验', unverified: '待核实', conflict: '存在冲突' })[r.densityReference.verificationStatus];
    const sources = r.densityReference.dataSources.map(source => source.reference).join('；');
    return { value: r.densityGPerMl, issue: null, warnings: ['库存参考值，未温度修正', ...r.warnings], statusText: `${r.origin === 'bottle' ? '库存瓶专属' : '通用参考'} · ${sources} · ${status}` };
  }
  if (row.densitySelection.kind !== 'manual') return { value: null, issue: '密度来源非法，不能回退为手动值', warnings: [], statusText: '密度来源无效' };
  // 手动值是用户提供的实际液体密度，绝不标记为已核实数据库值；借正式接口校验。
  const valid = volumeFromMass({ value: 0, unit: 'mg' }, row.density, 'uL');
  return valid.status === 'error' ? { value: null, issue: `手动密度：${errorText(valid.errors)}`, warnings: [], statusText: row.density === null ? '未提供密度' : '密度数值无效' }
    : { value: row.density, issue: null, warnings: ['用户手动提供密度·未核验·未温度修正'], statusText: '手动输入 · 未核验' };
}
function actualAmount(row: CalculationRowInput, purity: CalculationPurityResult): { value: number | null; issue: string | null; warnings: readonly string[]; massMg: number | null } {
  if (row.solution) {
    try {
      const unit = row.mode === 'volume' ? 'uL' : 'mg';
      const dose = row.mode === 'volume' ? row.actualVolumeUL : row.actualMassMg;
      if (dose === null) throw new Error('未填写商品溶液的实际用量');
      const result = solutionDose(row.solution, row.mw, { unit, value: dose });
      return { value: result.mmol, issue: result.mmol === null ? '请提供有效溶质的平均摩尔质量' : null, warnings: [], massMg: result.massMg };
    } catch (e) {
      return { value: null, issue: e instanceof Error ? e.message : String(e), warnings: [], massMg: row.actualMassMg };
    }
  }
  let actualMass = row.actualMassMg;
  let warnings: readonly string[] = [];
  if (row.mode === 'volume') {
    const density = densityFor(row); warnings = density.warnings;
    if (density.issue) return { value: null, issue: density.issue, warnings, massMg: actualMass };
    const r = massFromVolume({ value: row.actualVolumeUL, unit: 'uL' }, density.value, 'mg');
    if (r.status === 'error') return { value: null, issue: errorText(r.errors), warnings, massMg: actualMass };
    actualMass = r.mass.value;
  }
  if (purity.status === 'error') return { value: null, issue: purityErrorText(purity), warnings, massMg: actualMass };
  if (purity.effectivePercent === 100) {
    const r = amountFromMass({ value: actualMass, unit: 'mg' }, mw(row));
    return r.status === 'error' ? { value: null, issue: errorText(r.errors), warnings, massMg: actualMass } : { value: r.amount.value, issue: null, warnings, massMg: actualMass };
  }
  const r = effectiveAmountFromWeighedMass({ value: actualMass, unit: 'mg' }, mw(row), purity.effectivePercent);
  return r.status === 'error' ? { value: null, issue: errorText(r.errors), warnings, massMg: actualMass } : { value: r.effectiveAmount.value, issue: null, warnings, massMg: actualMass };
}

export function effectiveActual(row: CalculationRowInput) {
  return actualAmount(row, purityFor(row, undefined));
}

function plannedAmount(row: CalculationRowInput, purity: CalculationPurityResult, plan: PlannedAmount) {
  if (plan.unit === 'mmol') return { value: plan.value, issue: null };
  return actualAmount({ ...row, mode: plan.unit === 'mg' ? 'mass' : 'volume',
    actualMassMg: plan.unit === 'mg' ? plan.value : null, actualVolumeUL: plan.unit === 'uL' ? plan.value : null }, purity);
}
/** 第三个参数按行 ID 提供有独立来源、已确认适用的质量百分数，仅用于本次计算。 */
export function calculateWorkbench(
  rows: readonly CalculationRowInput[],
  baseReagentId: string | null,
  confirmedMassPurities?: ReadonlyMap<string, number>,
  plan?: ReactionPlan | null,
): ReadonlyMap<string, RowCalculation> {
  const results = new Map<string, RowCalculation>();
  const base = rows.find(r => r.id === baseReagentId);
  if (!base || rows.some((r, i) => !r.id.trim() || rows.findIndex(x => x.id === r.id) !== i)) {
    rows.forEach(r => results.set(r.id, empty('请选择有效且唯一的基准试剂'))); return results;
  }
  const basePurity = purityFor(base, confirmedMassPurities?.get(base.id));
  const baseActual = actualAmount(base, basePurity);
  const baseTarget = plan?.baseline ? plannedAmount(base, basePurity, plan.baseline) : baseActual;
  const fixed = new Map(plan?.fixed.map(item => [item.rowId, item.amount]));
  for (const row of rows) {
    const hasActual = row.mode === 'mass' ? row.actualMassMg !== null : row.actualVolumeUL !== null;
    const isBase = row.id === base.id;
    const purity = isBase ? basePurity : purityFor(row, confirmedMassPurities?.get(row.id));
    const actual = isBase ? baseActual : hasActual ? actualAmount(row, purity) : null;
    const relative = !fixed.has(row.id);
    if (relative && (baseTarget.issue || baseTarget.value === null)) {
      const result = empty(`基准${plan?.baseline ? '计划' : '实际'}投料无效：${baseTarget.issue ?? '未填写'}`);
      results.set(row.id, plan ? { ...result, actualMmol: hasActual ? actual?.value ?? null : null } : result);
      continue;
    }
    const fixedTarget = fixed.get(row.id);
    const fixedResult = fixedTarget ? plannedAmount(row, purity, fixedTarget) : null;
    const amount = amountFromEquivalents(baseTarget.value, base.eq, row.eq);
    // 基准实际mmol独立由实际质量/体积求得；eq无效只阻断相对eq推算。
    const n = fixedResult ? fixedResult.value : isBase ? baseTarget.value : amount.status === 'success' ? amount.amount.value : null;
    let result: RowCalculation = {
      ...empty(''), mmol: n, actualMmol: actual?.value ?? null,
      purityAssumption: !row.solution && purity.status === 'assumed' ? purity.reason : null,
      issue: [fixedResult ? fixedResult.issue : amount.status === 'error' ? errorText(amount.errors) : null, !row.solution && purity.status === 'error' ? purityErrorText(purity) : null].filter(Boolean).join('；') || null,
      warnings: actual?.warnings ?? [],
    };
    const explicit = fixedTarget ?? (isBase ? plan?.baseline : null);
    if (explicit?.unit === 'mg') result = { ...result, massMg: explicit.value };
    if (explicit?.unit === 'uL') result = { ...result, volumeUL: explicit.value };
    const fail = (issue: string): void => { results.set(row.id, { ...result, issue: [result.issue, issue].filter(Boolean).join('；') }); };
    if (n === null) { results.set(row.id, result); continue; }
    if (row.solution) {
      try {
        const solution = solutionDose(row.solution, row.mw, explicit && explicit.unit !== 'mmol'
          ? explicit : { unit: 'mmol', value: n });
        const missing = row.mode === 'volume' && solution.volumeUL === null ? '当前规格无法得到溶液体积，请核对瓶签浓度及溶液密度'
          : row.mode === 'mass' && solution.massMg === null ? '当前规格无法得到溶液总质量，请核对瓶签浓度及溶液密度' : null;
        results.set(row.id, { ...result, theoreticalMassMg: solution.soluteMg, massMg: solution.massMg, volumeUL: solution.volumeUL,
          issue: [result.issue, missing, hasActual ? actual?.issue : null].filter(Boolean).join('；') || null,
          warnings: ['瓶签规格已计入有效成分，计算未再次应用试剂纯度'] });
      } catch (e) { fail(e instanceof Error ? e.message : String(e)); }
      continue;
    }
    const pure = massFromAmount(n, mw(row), 'mg');
    if (pure.status === 'error') { fail(errorText(pure.errors)); continue; }
    result = { ...result, theoreticalMassMg: pure.mass.value };
    if (purity.status === 'error') { results.set(row.id, result); continue; }
    const weighed = weighingMassFromPureMass(pure.mass, purity.effectivePercent);
    if (weighed.status === 'error') { fail(errorText(weighed.errors)); continue; }
    let volume: number | null = null, issue: string | null = null;
    let warnings: readonly string[] = [];
    if (row.mode === 'volume' || fixedTarget?.unit === 'uL' || isBase && plan?.baseline?.unit === 'uL') {
      const d = densityFor(row); warnings = d.warnings; issue = d.issue;
      if (!issue) {
        const v = volumeFromMass(weighed.requiredWeighingMass, d.value, 'uL');
        if (v.status === 'error') issue = errorText(v.errors); else volume = v.volume.value;
      }
    }
    results.set(row.id, { ...result, massMg: result.massMg ?? weighed.requiredWeighingMass.value, volumeUL: result.volumeUL ?? volume,
      issue: [result.issue, issue, hasActual ? actual?.issue : null].filter(Boolean).join('；') || null, warnings });
  }
  return results;
}
