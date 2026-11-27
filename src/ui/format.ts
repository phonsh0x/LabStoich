/**
 * 显示层格式化：中文单位与数字格式只在这里处理，不参与任何计算。
 * 内部数据统一使用 mg / µL / mmol（见 docs/DATA_MODEL.md）。
 */
import type { RowCalculation } from './calculation';

export interface Quantity {
  readonly value: string;
  readonly unit: string;
}

function fixed(value: number, digits: number): string {
  const rendered = value.toFixed(digits);
  return value !== 0 && Number(rendered) === 0 ? value.toExponential(3) : rendered;
}

/** 1.50 → 1.5；1.25 → 1.25。仅用于换到 克 / 毫升 时去掉无意义的尾零。 */
function trimTrailingZeros(text: string): string {
  if (!text.includes('.')) return text;
  return text.replace(/0+$/, '').replace(/\.$/, '');
}

export function massQuantity(mg: number | null, auto: boolean): Quantity | null {
  if (mg === null || !Number.isFinite(mg)) return null;
  if (mg === 0) return { value: '0.00', unit: '毫克' };
  const abs = Math.abs(mg);
  if (!auto) return { value: fixed(mg, abs < 1 ? 3 : 2), unit: '毫克' };
  if (abs >= 1000) return { value: trimTrailingZeros(fixed(mg / 1000, 2)), unit: '克' };
  if (abs >= 0.1) return { value: fixed(mg, 2), unit: '毫克' };
  return { value: fixed(mg * 1000, 1), unit: '微克' };
}

export function volumeQuantity(ul: number | null, auto: boolean): Quantity | null {
  if (ul === null || !Number.isFinite(ul)) return null;
  if (ul === 0) return { value: '0.00', unit: '微升' };
  const abs = Math.abs(ul);
  if (!auto) return { value: fixed(ul, abs < 1 ? 3 : 2), unit: '微升' };
  if (abs >= 1000) return { value: trimTrailingZeros(fixed(ul / 1000, 2)), unit: '毫升' };
  return { value: fixed(ul, 2), unit: '微升' };
}

export function amountQuantity(mmol: number | null): Quantity | null {
  if (mmol === null || !Number.isFinite(mmol)) return null;
  return { value: fixed(mmol, 3), unit: '毫摩尔' };
}

export function quantityText(quantity: Quantity | null): string {
  return quantity ? `${quantity.value} ${quantity.unit}` : '—';
}

export function purityAssumptionText(assumption: RowCalculation['purityAssumption']): string | null {
  if (assumption === 'missing') return '纯度未提供 · 按 100% 估算';
  if (assumption === 'non-mass-indicator') return '非质量纯度指标不能作为质量纯度依据 · 按 100% 估算';
  return null;
}

export function calculationNotices(result: RowCalculation): readonly string[] {
  const estimate = purityAssumptionText(result.purityAssumption);
  return estimate && (result.actualMmol !== null || result.massMg !== null)
    ? [estimate, ...result.warnings]
    : result.warnings;
}

export function unspecifiedPurityLabel(result: RowCalculation): string {
  return result.purityAssumption === 'missing' ? '纯度未提供' : '指标未确认';
}

export function parseNumber(raw: string): number | null {
  const text = raw.trim();
  if (text === '' || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function isBlank(raw: string): boolean {
  return raw.trim() === '';
}
