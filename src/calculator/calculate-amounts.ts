import type { AmountCalculationResult, CalculationError, MolarAmountResult } from './types';
import { validateCalculationInput } from './validate-input';
import { productRatio } from './binary-product-ratio';

/** 独立eq换算：基准mmol>=0，双方eq>0；不依赖MW/纯度，不做显示舍入。 */
export function amountFromEquivalents(baseAmountMmol: unknown, baseEquivalents: unknown, equivalents: unknown): MolarAmountResult {
  const errors: CalculationError[] = [];
  for (const [path, value] of [['baseAmountMmol', baseAmountMmol], ['baseEquivalents', baseEquivalents], ['equivalents', equivalents]] as const) {
    const code = value == null ? 'required' : typeof value !== 'number' ? 'invalid-type'
      : !Number.isFinite(value) ? 'not-finite' : (path === 'baseAmountMmol' ? value < 0 : value <= 0) ? 'out-of-range' : null;
    if (code) errors.push({ code, field: path === 'baseAmountMmol' ? 'baseAmountMmol' : 'equivalents', path, reagentId: null });
  }
  const [first, ...rest] = errors;
  if (first) return { status: 'error', errors: [first, ...rest] };
  if (typeof baseAmountMmol !== 'number' || typeof baseEquivalents !== 'number' || typeof equivalents !== 'number') throw new Error('Unreachable validation state');
  const value = productRatio(baseAmountMmol, equivalents, baseEquivalents);
  if (!Number.isFinite(value) || (baseAmountMmol > 0 && value === 0)) {
    return { status: 'error', errors: [{ code: Number.isFinite(value) ? 'numeric-underflow' : 'numeric-overflow', field: 'amountMmol', path: 'amount.value', reagentId: null }] };
  }
  return { status: 'success', amount: { value, unit: 'mmol' } };
}

/** input为标准化CalculationInput结构；baseAmountMmol是独立已知基准mmol，不从质量推导。 */
export function calculateAmounts(input: unknown, baseAmountMmol: unknown): AmountCalculationResult {
  const validation = validateCalculationInput(input);
  const errors: CalculationError[] = validation.status === 'error' ? [...validation.errors] : [];
  let code: CalculationError['code'] | null = null;
  if (baseAmountMmol == null) code = 'required';
  else if (typeof baseAmountMmol !== 'number') code = 'invalid-type';
  else if (!Number.isFinite(baseAmountMmol)) code = 'not-finite';
  else if (baseAmountMmol < 0) code = 'out-of-range';
  if (code !== null) errors.push({ code, field: 'baseAmountMmol', reagentId: null, path: 'baseAmountMmol' });
  const [firstError, ...otherErrors] = errors;
  if (firstError !== undefined) return { status: 'error', errors: [firstError, ...otherErrors] };
  if (validation.status !== 'success' || typeof baseAmountMmol !== 'number') throw new Error('Unreachable validation state');
  const normalized = validation.input;
  // TASK-005已验证基准存在且eq为正有限数；不改变原输入或重新排序。
  const base = normalized.reagents.find(row => row.id === normalized.baseReagentId)!;
  const rows = normalized.reagents.flatMap((row, index) => {
    const result = amountFromEquivalents(baseAmountMmol, base.equivalents, row.equivalents);
    if (result.status === 'error') {
      errors.push(...result.errors.map(error => ({ ...error, reagentId: row.id, path: `reagents[${index}].amountMmol` })));
      return [];
    }
    return [{ id: row.id, amountMmol: result.amount.value }];
  });
  const [numericError, ...restErrors] = errors;
  if (numericError !== undefined) return { status: 'error', errors: [numericError, ...restErrors] };
  const [first, ...rest] = rows;
  // 非空行集由验证器保证；本模块不生成质量或体积成功值。
  return { status: 'success', baseReagentId: base.id, baseAmountMmol, reagents: [first!, ...rest] };
}
