import type { CalculationError, MassConversionResult, VolumeConversionResult } from './types';
import { convertMass } from './convert-mass';
import { productRatio } from './binary-product-ratio';

type Errors = CalculationError[];
function add(errors: Errors, code: CalculationError['code'], field: CalculationError['field'], path: string): void {
  errors.push({ code, field, path, reagentId: null });
}
function checkNumber(value: unknown, positive: boolean, field: CalculationError['field'], path: string, errors: Errors): value is number {
  if (value == null) add(errors, 'required', field, path);
  else if (typeof value !== 'number') add(errors, 'invalid-type', field, path);
  else if (!Number.isFinite(value)) add(errors, 'not-finite', field, path);
  else if (positive ? value <= 0 : value < 0) add(errors, 'out-of-range', field, path);
  else return true;
  return false;
}
function checkUnit(value: unknown, volume: boolean, field: CalculationError['field'], path: string, errors: Errors): void {
  if (value == null) add(errors, 'required', field, path);
  else if (typeof value !== 'string') add(errors, 'invalid-type', field, path);
  else if (!(volume ? value === 'uL' || value === 'mL' : value === 'mg' || value === 'g')) add(errors, 'invalid-unit', field, path);
}
function numericError(value: number, input: number, field: CalculationError['field'], path: string): CalculationError | null {
  return !Number.isFinite(value) || (input > 0 && value === 0)
    ? { code: Number.isFinite(value) ? 'numeric-underflow' : 'numeric-overflow', field, path, reagentId: null } : null;
}

/** 实际液体质量→体积；densityGPerMl明确为g/mL，不应用纯度或温度修正。 */
export function volumeFromMass(mass: unknown, densityGPerMl: unknown, targetUnit: unknown): VolumeConversionResult {
  const sourceUnit = typeof mass === 'object' && mass !== null && Object.hasOwn(mass, 'unit')
    ? (mass as Record<string, unknown>).unit : undefined;
  const checked = convertMass(mass, sourceUnit === 'g' ? 'g' : 'mg'); // 同单位复用验证，不生成中间mg。
  const errors: Errors = checked.status === 'error' ? [...checked.errors] : [];
  const validDensity = checkNumber(densityGPerMl, true, 'densityGPerMl', 'densityGPerMl', errors);
  checkUnit(targetUnit, true, 'targetVolumeUnit', 'targetUnit', errors);
  const [first, ...rest] = errors;
  if (first) return { status: 'error', errors: [first, ...rest] };
  if (checked.status !== 'success' || !validDensity || (targetUnit !== 'uL' && targetUnit !== 'mL')) throw new Error('Unreachable validation state');
  const sameScale = (checked.mass.unit === 'mg') === (targetUnit === 'uL');
  const value = productRatio(checked.mass.value, sameScale || targetUnit === 'mL' ? 1 : 1000, densityGPerMl, 1, !sameScale && targetUnit === 'mL' ? 1000 : 1);
  const error = numericError(value, checked.mass.value, 'volumeValue', 'volume.value');
  return error ? { status: 'error', errors: [error] } : { status: 'success', volume: { value, unit: targetUnit } };
}

/** 实际液体体积→实际液体质量；不能将密度当摩尔浓度或纯溶质质量。 */
export function massFromVolume(volume: unknown, densityGPerMl: unknown, targetUnit: unknown): MassConversionResult {
  const errors: Errors = [];
  let value: unknown, unit: unknown;
  if (volume == null) add(errors, 'required', 'input', 'volume');
  else if (typeof volume !== 'object' || Array.isArray(volume)) add(errors, 'invalid-type', 'input', 'volume');
  else {
    for (const key of Object.getOwnPropertyNames(volume).sort()) {
      if (key !== 'value' && key !== 'unit') add(errors, 'unexpected-field', 'input', `volume.${key}`);
    }
    const object = volume as Record<string, unknown>;
    value = Object.hasOwn(object, 'value') ? object.value : undefined;
    unit = Object.hasOwn(object, 'unit') ? object.unit : undefined;
    checkNumber(value, false, 'volumeValue', 'volume.value', errors);
    checkUnit(unit, true, 'volumeUnit', 'volume.unit', errors);
  }
  const validDensity = checkNumber(densityGPerMl, true, 'densityGPerMl', 'densityGPerMl', errors);
  checkUnit(targetUnit, false, 'targetMassUnit', 'targetUnit', errors);
  const [first, ...rest] = errors;
  if (first) return { status: 'error', errors: [first, ...rest] };
  if (typeof value !== 'number' || !validDensity || (unit !== 'uL' && unit !== 'mL') || (targetUnit !== 'mg' && targetUnit !== 'g')) throw new Error('Unreachable validation state');
  const sameScale = (unit === 'uL') === (targetUnit === 'mg');
  const converted = productRatio(value, densityGPerMl, !sameScale && targetUnit === 'g' ? 1000 : 1, !sameScale && targetUnit === 'mg' ? 1000 : 1);
  const error = numericError(converted, value, 'massValue', 'mass.value');
  return error ? { status: 'error', errors: [error] } : { status: 'success', mass: { value: converted, unit: targetUnit } };
}
