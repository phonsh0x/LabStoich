import type { CalculationError, MassConversionResult, MolarAmountResult } from './types';
import { convertMass } from './convert-mass';
import { productRatio } from './binary-product-ratio';

type Errors = CalculationError[];
function checkAmount(value: unknown, errors: Errors): value is number {
  let code: CalculationError['code'] | null = null;
  if (value == null) code = 'required';
  else if (typeof value !== 'number') code = 'invalid-type';
  else if (!Number.isFinite(value)) code = 'not-finite';
  else if (value < 0) code = 'out-of-range';
  if (code === null) return true;
  errors.push({ code, field: 'amountMmol', path: 'amountMmol', reagentId: null });
  return false;
}

/** @internal 沿用TASK-005的AverageMolarMass校验，不作为UI计算接口。 */
export function checkMw(mw: unknown, errors: Errors): number | null {
  const add = (code: CalculationError['code'], path: string): void => {
    errors.push({ code, field: 'averageMolarMass', path, reagentId: null });
  };
  if (mw == null) { add('required', 'averageMolarMass'); return null; }
  if (typeof mw !== 'object' || Array.isArray(mw)) { add('invalid-type', 'averageMolarMass'); return null; }
  const object = mw as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(object).sort()) {
    if (!['kind', 'value', 'unit'].includes(key)) add('unexpected-field', `averageMolarMass.${key}`);
  }
  const own = (key: string): unknown => Object.hasOwn(object, key) ? object[key] : undefined;
  const kind = own('kind'), unit = own('unit'), value = own('value');
  if (kind == null) add('required', 'averageMolarMass.kind');
  else if (typeof kind !== 'string') add('invalid-type', 'averageMolarMass.kind');
  else if (kind !== 'average') add('invalid-mass-kind', 'averageMolarMass.kind');
  if (unit == null) add('required', 'averageMolarMass.unit');
  else if (typeof unit !== 'string') add('invalid-type', 'averageMolarMass.unit');
  else if (unit !== 'g/mol') add('invalid-unit', 'averageMolarMass.unit');
  if (value == null) add('required', 'averageMolarMass.value');
  else if (typeof value !== 'number') add('invalid-type', 'averageMolarMass.value');
  else if (!Number.isFinite(value)) add('not-finite', 'averageMolarMass.value');
  else if (value <= 0) add('out-of-range', 'averageMolarMass.value');
  else return value;
  return null;
}
function numericError(value: number, nonzero: boolean, field: CalculationError['field'], path: string): CalculationError | null {
  if (Number.isFinite(value) && (!nonzero || value !== 0)) return null;
  return { code: Number.isFinite(value) ? 'numeric-underflow' : 'numeric-overflow', field, path, reagentId: null };
}

/** amountMmol为非负有限mmol；MW必须是AverageMolarMass，targetUnit仅mg/g。 */
export function massFromAmount(amountMmol: unknown, mw: unknown, targetUnit: unknown): MassConversionResult {
  const errors: Errors = [];
  const validAmount = checkAmount(amountMmol, errors);
  const molarMass = checkMw(mw, errors);
  if (targetUnit == null) errors.push({ code: 'required', field: 'targetMassUnit', path: 'targetUnit', reagentId: null });
  else if (typeof targetUnit !== 'string') errors.push({ code: 'invalid-type', field: 'targetMassUnit', path: 'targetUnit', reagentId: null });
  else if (targetUnit !== 'mg' && targetUnit !== 'g') errors.push({ code: 'invalid-unit', field: 'targetMassUnit', path: 'targetUnit', reagentId: null });
  const [first, ...rest] = errors;
  if (first !== undefined) return { status: 'error', errors: [first, ...rest] };
  if (!validAmount || typeof amountMmol !== 'number' || molarMass === null || (targetUnit !== 'mg' && targetUnit !== 'g')) throw new Error('Unreachable validation state');
  // g直接用n*MW/1000，不先生成可能溢出的mg中间结果。
  const value = productRatio(amountMmol, molarMass, targetUnit === 'g' ? 1000 : 1);
  const error = numericError(value, amountMmol > 0, 'massValue', 'mass.value');
  return error ? { status: 'error', errors: [error] } : { status: 'success', mass: { value, unit: targetUnit } };
}

/** mass复用MassQuantity；返回mmol，不修正纯度、密度或浓度。 */
export function amountFromMass(mass: unknown, mw: unknown): MolarAmountResult {
  // 仅同单位调用convertMass以验证/复制量值，不做可溢出的g→mg中间转换。
  const sourceUnit = typeof mass === 'object' && mass !== null && Object.hasOwn(mass, 'unit')
    ? (mass as Record<string, unknown>).unit : undefined;
  const checked = convertMass(mass, sourceUnit === 'g' ? 'g' : 'mg');
  const errors: Errors = checked.status === 'error' ? [...checked.errors] : [];
  const molarMass = checkMw(mw, errors);
  const [first, ...rest] = errors;
  if (first !== undefined) return { status: 'error', errors: [first, ...rest] };
  if (checked.status !== 'success' || molarMass === null) throw new Error('Unreachable validation state');
  const value = productRatio(checked.mass.value, checked.mass.unit === 'g' ? 1000 : 1, molarMass);
  const error = numericError(value, checked.mass.value > 0, 'amountMmol', 'amount.value');
  return error ? { status: 'error', errors: [error] } : { status: 'success', amount: { value, unit: 'mmol' } };
}
