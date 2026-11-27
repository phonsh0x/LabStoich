import type { CalculationError, CalculationPurityKind, CalculationPurityResult, WeighingMassResult, EffectiveMassResult, EffectiveAmountResult } from './types';
import { convertMass } from './convert-mass';
import { checkMw } from './mass-amount';
import { productRatio } from './binary-product-ratio';

function checkMass(mass: unknown) {
  const unit = typeof mass === 'object' && mass !== null && Object.hasOwn(mass, 'unit')
    ? (mass as Record<string, unknown>).unit : undefined;
  return convertMass(mass, unit === 'g' ? 'g' : 'mg'); // 同单位验证，不先转mg。
}
function checkPurity(p: unknown, errors: CalculationError[]): p is number {
  let code: CalculationError['code'] | null = null;
  if (p == null) code = 'required';
  else if (typeof p !== 'number') code = 'invalid-type';
  else if (!Number.isFinite(p)) code = 'not-finite';
  else if (p <= 0 || p > 100) code = 'out-of-range';
  if (code === null) return true;
  errors.push({ code, field: 'massPurityPercent', path: 'massPurityPercent', reagentId: null });
  return false;
}

/** 解析一次投料的有效质量百分数。空值用 null 表示，非法原文应原样传入。 */
export function resolveCalculationPurity(
  percent: unknown,
  kind: CalculationPurityKind,
  confirmedMassPurityPercent: unknown = null,
): CalculationPurityResult {
  const errors: CalculationError[] = [];
  if (percent != null && !checkPurity(percent, errors)) {
    return { status: 'error', errors: [errors[0]!] };
  }
  if (kind === 'mass-percent' && typeof percent === 'number') {
    return { status: 'provided', effectivePercent: percent };
  }
  if (confirmedMassPurityPercent != null) {
    return checkPurity(confirmedMassPurityPercent, errors)
      ? { status: 'provided', effectivePercent: confirmedMassPurityPercent }
      : { status: 'error', errors: [{ ...errors[0]!, path: 'confirmedMassPurityPercent' }] };
  }
  if (kind === 'unknown' && percent != null) {
    return { status: 'error', errors: [{ code: 'unconfirmed-purity-kind', field: 'massPurityPercent', path: 'purityKind', reagentId: null }] };
  }
  const reason = kind === 'mass-percent' || kind === 'unknown' ? 'missing' : 'non-mass-indicator';
  return { status: 'assumed', effectivePercent: 100, reason };
}

function numerical(value: number, nonzero: boolean, field: 'massValue' | 'amountMmol', path: string): CalculationError | null {
  if (Number.isFinite(value) && (!nonzero || value !== 0)) return null;
  return { code: Number.isFinite(value) ? 'numeric-underflow' : 'numeric-overflow', field, path, reagentId: null };
}

/** 理论纯物质质量→实际应称量。调用方须传入明确解析的有效质量百分数。 */
export function weighingMassFromPureMass(pureMass: unknown, massPurityPercent: unknown): WeighingMassResult {
  const checked = checkMass(pureMass);
  const errors: CalculationError[] = checked.status === 'error'
    ? checked.errors.map(e => ({ ...e, path: (e.path ?? 'mass').replace(/^mass/, 'pureMass') })) : [];
  const valid = checkPurity(massPurityPercent, errors);
  const [first, ...rest] = errors;
  if (first) return { status: 'error', errors: [first, ...rest] };
  if (checked.status !== 'success' || !valid) throw new Error('Unreachable validation state');
  const value = productRatio(checked.mass.value, 100, massPurityPercent);
  const error = numerical(value, checked.mass.value > 0, 'massValue', 'requiredWeighingMass.value');
  return error ? { status: 'error', errors: [error] } : {
    status: 'success', requiredWeighingMass: { value, unit: checked.mass.unit },
  };
}

/** 实际已称量→有效纯物质质量，保持输入mg/g单位，只乘一次P/100。 */
export function effectiveMassFromWeighedMass(weighedMass: unknown, massPurityPercent: unknown): EffectiveMassResult {
  const checked = checkMass(weighedMass);
  const errors: CalculationError[] = checked.status === 'error'
    ? checked.errors.map(e => ({ ...e, path: (e.path ?? 'mass').replace(/^mass/, 'weighedMass') })) : [];
  const valid = checkPurity(massPurityPercent, errors);
  const [first, ...rest] = errors;
  if (first) return { status: 'error', errors: [first, ...rest] };
  if (checked.status !== 'success' || !valid) throw new Error('Unreachable validation state');
  const value = productRatio(checked.mass.value, massPurityPercent, 100);
  const error = numerical(value, checked.mass.value > 0, 'massValue', 'effectiveMass.value');
  return error ? { status: 'error', errors: [error] } : {
    status: 'success', effectiveMass: { value, unit: checked.mass.unit },
  };
}

/** 实际已称量→有效mmol；已含一次纯度修正，不要先调用effectiveMass再传入。 */
export function effectiveAmountFromWeighedMass(weighedMass: unknown, mw: unknown, massPurityPercent: unknown): EffectiveAmountResult {
  const checked = checkMass(weighedMass);
  const errors: CalculationError[] = checked.status === 'error'
    ? checked.errors.map(e => ({ ...e, path: (e.path ?? 'mass').replace(/^mass/, 'weighedMass') })) : [];
  const weight = checkMw(mw, errors);
  const valid = checkPurity(massPurityPercent, errors);
  const [first, ...rest] = errors;
  if (first) return { status: 'error', errors: [first, ...rest] };
  if (checked.status !== 'success' || weight === null || !valid) throw new Error('Unreachable validation state');
  const value = checked.mass.unit === 'g'
    ? productRatio(checked.mass.value, massPurityPercent, weight, 10)
    : productRatio(checked.mass.value, massPurityPercent, weight, 1, 100);
  const error = numerical(value, checked.mass.value > 0, 'amountMmol', 'effectiveAmount.value');
  return error ? { status: 'error', errors: [error] } : {
    status: 'success', effectiveAmount: { value, unit: 'mmol' },
  };
}
