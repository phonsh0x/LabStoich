import type { ReactionConcentrationTarget } from '../calculator/reaction-concentration';

export interface ReactionConcentrationPlan extends ReactionConcentrationTarget {
  readonly referenceRowId: string;
  readonly liquidRowIds: readonly string[] | null;
}

export interface PlannedAmount {
  readonly value: number;
  readonly unit: 'mmol' | 'mg' | 'uL';
}

export interface ReactionPlan {
  readonly concentration?: ReactionConcentrationPlan;
  readonly baseline: PlannedAmount | null;
  readonly fixed: readonly { readonly rowId: string; readonly amount: PlannedAmount }[];
}

export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

export const exact = (value: unknown, keys: readonly string[]): value is Record<string, unknown> =>
  object(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function amount(value: unknown, allowMmol: boolean): boolean {
  return exact(value, ['value', 'unit']) && typeof value.value === 'number' && Number.isFinite(value.value)
    && value.value > 0 && (value.unit === 'mg' || value.unit === 'uL' || (allowMmol && value.unit === 'mmol'));
}

export function validPlan(value: unknown, ids: Set<string>, baselineId: unknown): value is ReactionPlan {
  if (!object(value) || !exact(value, Object.hasOwn(value, 'concentration') ? ['baseline', 'fixed', 'concentration'] : ['baseline', 'fixed']) || (value.baseline !== null && !amount(value.baseline, true))
      || !Array.isArray(value.fixed) || value.fixed.length > ids.size) return false;
  const used = new Set<string>();
  for (const item of value.fixed) {
    if (!exact(item, ['rowId', 'amount']) || typeof item.rowId !== 'string' || item.rowId === baselineId
      || !ids.has(item.rowId) || used.has(item.rowId) || !amount(item.amount, false)) return false;
    used.add(item.rowId);
  }
  if (Object.hasOwn(value, 'concentration') && !validConcentrationPlan(value.concentration, ids)) return false;
  return true;
}

function validConcentrationPlan(value: unknown, ids: Set<string>): value is ReactionConcentrationPlan {
  if (!exact(value, ['referenceRowId', 'basis', 'kind', 'value', 'liquidRowIds'])
    || typeof value.referenceRowId !== 'string' || !ids.has(value.referenceRowId)
    || (value.basis !== 'final' && value.basis !== 'solvent') || (value.kind !== 'molar' && value.kind !== 'volume')
    || typeof value.value !== 'number' || !Number.isFinite(value.value) || value.value <= 0) return false;
  if (value.liquidRowIds === null) return true;
  return value.basis === 'final' && Array.isArray(value.liquidRowIds) && value.liquidRowIds.length <= ids.size
    && new Set(value.liquidRowIds).size === value.liquidRowIds.length
    && value.liquidRowIds.every(id => typeof id === 'string' && ids.has(id));
}
