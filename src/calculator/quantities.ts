import { productRatio } from './binary-product-ratio';

export function quantity(value: number | null | undefined, label: string, allowZero = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || (allowZero ? value < 0 : value <= 0)) {
    throw new Error(`${label}需为${allowZero ? '非负' : '大于零的'}有限数值`);
  }
  return value;
}

/** 正数因子允许先按整数有效位计算，避免中间溢出、下溢。 */
export function ratio(numerator: readonly number[], denominator: readonly number[] = []): number {
  for (const n of numerator) quantity(n, '计算因子', true);
  for (const d of denominator) quantity(d, '除数');
  if (numerator.includes(0)) return 0;
  if (numerator.length > 3 || denominator.length > 2) throw new Error('计算因子过多');
  const [a = 1, b = 1, scale = 1] = numerator;
  const [c = 1, divisorScale = 1] = denominator;
  const result = productRatio(a, b, c, scale, divisorScale);
  if (result === 0 || !Number.isFinite(result)) throw new Error('计算结果超出可表示范围');
  return result;
}

export function massFraction(percent: number): number {
  quantity(percent, '质量百分比');
  if (percent > 100) throw new Error('质量百分比不能超过 100%');
  return ratio([percent], [100]);
}
