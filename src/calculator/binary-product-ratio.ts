/** @internal 已验证非负a、正b/c及正scale的内部算术，调用方负责验证和结果错误处理。 */
/** 正有限Number的精确表示：significand * 2**exponent。 */
function binaryParts(value: number): { significand: bigint; exponent: number } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  const bits = view.getBigUint64(0);
  const exponent = Number((bits >> 52n) & 0x7ffn);
  const fraction = bits & ((1n << 52n) - 1n);
  return exponent === 0
    ? { significand: fraction, exponent: -1074 }
    : { significand: (1n << 52n) | fraction, exponent: exponent - 1075 };
}
function bitLength(value: bigint): number {
  let length = 0;
  for (; value > 0n; value >>= 1n) length += 1;
  return length;
}

/** 精确组合已验证数与比例因子的二进制有理数，最后按binary64最近值/偶数规则舍入一次。 */
export function productRatio(a: number, b: number, c: number, numeratorScale = 1, denominatorScale = 1): number {
  if (a === 0) return 0;
  if (b === c && numeratorScale === denominatorScale) return a;
  const x = binaryParts(a), y = binaryParts(b), z = binaryParts(c);
  const ns = binaryParts(numeratorScale), ds = binaryParts(denominatorScale);
  const numerator = x.significand * y.significand * ns.significand;
  const denominator = z.significand * ds.significand;
  const exponent = x.exponent + y.exponent + ns.exponent - z.exponent - ds.exponent;
  let ratioExponent = bitLength(numerator) - bitLength(denominator);
  if (ratioExponent >= 0
    ? numerator < (denominator << BigInt(ratioExponent))
    : (numerator << BigInt(-ratioExponent)) < denominator) ratioExponent -= 1;
  const outputExponent = ratioExponent + exponent;
  if (outputExponent > 1023) return Infinity;
  // 正常数保留53位；子正常数使用固定2**-1074间隔，没有任意阈值。
  const quantumExponent = Math.max(outputExponent - 52, -1074);
  const shift = exponent - quantumExponent;
  const n = shift >= 0 ? numerator << BigInt(shift) : numerator;
  const d = shift < 0 ? denominator << BigInt(-shift) : denominator;
  // 即使略高于MAX还能舍入回MAX，也明确拒绝数学上超出有限范围的结果。
  if (outputExponent === 1023 && n > ((1n << 53n) - 1n) * d) return Infinity;
  let quotient = n / d;
  const twiceRemainder = (n % d) * 2n;
  if (twiceRemainder > d || (twiceRemainder === d && (quotient & 1n) !== 0n)) quotient += 1n;
  // quotient最多2**53，Number转换精确；这里只进行最终binary64舍入，不做显示格式化。
  return Number(quotient) * 2 ** quantumExponent;
}
