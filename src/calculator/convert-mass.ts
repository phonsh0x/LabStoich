import type { CalculationError, CalculationErrorCode, MassConversionResult } from './types';
import { productRatio } from './binary-product-ratio';

/** 独立质量单位转换；不解析字符串、不修改mass、不涉及MW。 */
export function convertMass(mass: unknown, targetUnit: unknown): MassConversionResult {
  const errors: CalculationError[] = [];
  const add = (code: CalculationErrorCode, field: CalculationError['field'], path: string): void => {
    errors.push({ code, field, path, reagentId: null });
  };
  let value: unknown;
  let unit: unknown;
  if (mass === null || mass === undefined) add('required', 'input', 'mass');
  else if (typeof mass !== 'object' || Array.isArray(mass)) add('invalid-type', 'input', 'mass');
  else {
    for (const key of Object.getOwnPropertyNames(mass).sort()) {
      if (key !== 'value' && key !== 'unit') add('unexpected-field', 'input', `mass.${key}`);
    }
    const object = mass as Record<string, unknown>;
    value = Object.hasOwn(object, 'value') ? object.value : undefined;
    unit = Object.hasOwn(object, 'unit') ? object.unit : undefined;
    if (value == null) add('required', 'massValue', 'mass.value');
    else if (typeof value !== 'number') add('invalid-type', 'massValue', 'mass.value');
    else if (!Number.isFinite(value)) add('not-finite', 'massValue', 'mass.value');
    else if (value < 0) add('out-of-range', 'massValue', 'mass.value');
    if (unit == null) add('required', 'massUnit', 'mass.unit');
    else if (typeof unit !== 'string') add('invalid-type', 'massUnit', 'mass.unit');
    else if (unit !== 'mg' && unit !== 'g') add('invalid-unit', 'massUnit', 'mass.unit');
  }
  if (targetUnit == null) add('required', 'targetMassUnit', 'targetUnit');
  else if (typeof targetUnit !== 'string') add('invalid-type', 'targetMassUnit', 'targetUnit');
  else if (targetUnit !== 'mg' && targetUnit !== 'g') add('invalid-unit', 'targetMassUnit', 'targetUnit');
  const [first, ...rest] = errors;
  if (first !== undefined) return { status: 'error', errors: [first, ...rest] };
  // 上述验证保证这些条件；显式保护类型收窄，不做隐式转换。
  if (typeof value !== 'number' || (unit !== 'mg' && unit !== 'g') || (targetUnit !== 'mg' && targetUnit !== 'g')) {
    throw new Error('Unreachable validation state');
  }
  const converted = unit === targetUnit ? value : unit === 'g'
    ? productRatio(value, 1000, 1) : productRatio(value, 1, 1000);
  if (!Number.isFinite(converted) || (value > 0 && converted === 0)) {
    return { status: 'error', errors: [{
      code: Number.isFinite(converted) ? 'numeric-underflow' : 'numeric-overflow',
      field: 'massValue', path: 'mass.value', reagentId: null,
    }] };
  }
  return { status: 'success', mass: { value: converted, unit: targetUnit } };
}
