import { massFraction, quantity, ratio } from './quantities';
import { volumeFromMass } from './density';
import { weighingMassFromPureMass } from './purity';

const concentrationScales = {
  M: ['molar', 1], mM: ['molar', 1e-3], 'μM': ['molar', 1e-6], nM: ['molar', 1e-9],
  'mol/L': ['molar', 1], 'mmol/L': ['molar', 1e-3], 'μmol/L': ['molar', 1e-6], 'nmol/L': ['molar', 1e-9],
  'g/L': ['mass', 1], 'mg/L': ['mass', 1e-3], 'mg/mL': ['mass', 1], 'μg/mL': ['mass', 1e-3], 'ng/mL': ['mass', 1e-6],
  '% w/w': ['weight', 10], '% w/v': ['mass', 10], '% v/v': ['volume', 10],
} as const;
export type ConcentrationUnit = keyof typeof concentrationScales;
export const concentrationUnits = Object.keys(concentrationScales) as ConcentrationUnit[];
export type Concentration = { value: number; unit: ConcentrationUnit };
export interface ConcentrationContext { mw?: number | undefined; solutionDensity?: number | undefined; soluteDensity?: number | undefined }

export function convertConcentration(input: Concentration, unit: ConcentrationUnit, context: ConcentrationContext = {}, toContext = context) {
  if (!Object.hasOwn(concentrationScales, input.unit) || !Object.hasOwn(concentrationScales, unit)) throw new Error('浓度单位无效');
  const value = quantity(input.value, '浓度', true);
  const [source, sourceScale] = concentrationScales[input.unit], [target, targetScale] = concentrationScales[unit];
  if ((source === 'weight' || source === 'volume') && value > 100) throw new Error('w/w 与 v/v 不能超过 100%');
  if (source === target && (source !== 'weight' || context.solutionDensity === toContext.solutionDensity)) return ratio([value, sourceScale], [targetScale]);
  const factor = (basis: typeof source, data: ConcentrationContext) => {
    if (basis === 'molar') return quantity(data.mw, '平均摩尔质量（g/mol）');
    if (basis === 'weight') return quantity(data.solutionDensity, '对应溶液密度（g/mL）');
    if (basis === 'volume') return quantity(data.soluteDensity, '适用纯溶质密度（g/mL）');
    return 1;
  };
  const result = ratio([value, sourceScale, factor(source, context)], [targetScale, factor(target, toContext)]);
  if ((target === 'weight' || target === 'volume') && result > 100) throw new Error('换算所得百分比超过 100%，请核对密度和输入口径');
  return result;
}

export function volumeMl(value: number, unit: string) {
  const scales: Readonly<Record<string, number>> = { L: 1000, mL: 1, 'μL': 0.001 };
  if (!Object.hasOwn(scales, unit)) throw new Error('体积单位无效');
  return ratio([quantity(value, '体积'), scales[unit]!]);
}

type Preparation = { concentration: Concentration; volumeMl: number; massMg?: never }
  | { concentration?: never; volumeMl: number; massMg: number }
  | { concentration: Concentration; volumeMl?: never; massMg: number };
export function prepareSolution(input: Preparation, outputUnit: ConcentrationUnit,
  context: ConcentrationContext, purityPercent?: number, reagentDensity?: number) {
  const purity = purityPercent === undefined ? 1 : massFraction(purityPercent);
  const stockPure = input.massMg === undefined ? undefined : ratio([quantity(input.massMg, '试剂质量', true), purity]);
  const gPerL = input.concentration && convertConcentration(input.concentration, 'g/L', context);
  const volume = input.volumeMl === undefined
    ? ratio([quantity(stockPure, '纯溶质质量')], [quantity(gPerL, '目标质量浓度')])
    : quantity(input.volumeMl, '最终定容体积');
  const pureMassMg = stockPure ?? ratio([quantity(gPerL, '质量浓度', true), volume]);
  const concentration = convertConcentration({ value: ratio([pureMassMg], [volume]), unit: 'g/L' }, outputUnit, context);
  const weighing = input.massMg === undefined ? weighingMassFromPureMass({ value: pureMassMg, unit: 'mg' }, purityPercent ?? 100) : null;
  if (weighing?.status === 'error') throw new Error('称取质量无法计算');
  const massMg = input.massMg ?? (weighing?.status === 'success' ? weighing.requiredWeighingMass.value : pureMassMg);
  const liquid = reagentDensity === undefined ? null : volumeFromMass({ value: massMg, unit: 'mg' }, reagentDensity, 'mL');
  if (liquid?.status === 'error') throw new Error('液体试剂密度或体积无效');
  return { concentration, outputUnit, finalMl: volume, pureMassMg, massMg, reagentMl: liquid?.volume.value ?? null };
}

export function dilution(stock: number | undefined, target: number | undefined,
  takeMl: number | undefined, finalMl: number | undefined, givenFactor?: number) {
  for (const x of [stock, target, takeMl, finalMl, givenFactor]) if (x !== undefined) quantity(x, '稀释参数');
  const factors = [givenFactor, stock !== undefined && target !== undefined ? ratio([stock], [target]) : undefined,
    takeMl !== undefined && finalMl !== undefined ? ratio([finalMl], [takeMl]) : undefined].filter((x): x is number => x !== undefined);
  const factor = quantity(factors[0], '稀释倍数（由两浓度、两体积或已知倍数确定）');
  if (factor < 1 || factors.some(n => n < 1)) throw new Error('普通稀释要求母液浓度不低于目标浓度，且移取量不超过定容体积');
  if (factors.some(n => Math.abs(n - factor) / Math.max(n, factor) > 16 * Number.EPSILON)) throw new Error('已填写的浓度、体积或倍数彼此不一致');
  const source = stock ?? (target === undefined ? null : ratio([target, factor]));
  const concentration = target ?? (stock === undefined ? null : ratio([stock], [factor]));
  const take = takeMl ?? (finalMl === undefined ? null : ratio([finalMl], [factor]));
  const final = finalMl ?? (takeMl === undefined ? null : ratio([takeMl, factor]));
  if (source === null && take === null) throw new Error('请加填至少一个浓度或体积');
  return { stock: source, target: concentration, takeMl: take, finalMl: final, factor };
}

export function dilutionSeries(stock: number, targets: readonly number[], sampleMl: number, serial: boolean, minTakeMl = 0) {
  quantity(stock, '母液浓度');
  quantity(sampleMl, '每份所需留样体积');
  quantity(minTakeMl, '可靠移取体积下限', true);
  if (!targets.length || targets.length > 100) throw new Error('请输入 1–100 个目标浓度');
  let downstream = 0;
  const rows = targets.map((target, i) => {
    const source = serial ? targets[i - 1] ?? stock : stock;
    const { factor } = dilution(source, target, undefined, sampleMl);
    return { sample: i + 1, source: serial && i > 0 ? String(i) : '母液', target, factor };
  });
  return rows.reverse().map(row => {
    const finalMl = quantity(sampleMl + downstream, '总定容体积');
    const takeMl = ratio([finalMl], [row.factor]);
    if (serial) downstream = takeMl;
    return { ...row, takeMl, finalMl, remainingMl: sampleMl, belowMinimum: takeMl < minTakeMl };
  }).reverse();
}

export function mixVolumes(totalMl: number, parts: readonly { name: string; part: number }[], percentages: boolean) {
  quantity(totalMl, '混合前计划体积之和');
  if (parts.length < 2 || parts.length > 100) throw new Error('请输入 2–100 个溶剂组分');
  for (const item of parts) {
    if (!item.name.trim()) throw new Error('请填写溶剂组分名称');
    quantity(item.part, '组分比例', true);
  }
  const normalizer = percentages ? 100 : Math.max(...parts.map(item => item.part));
  const normalized = parts.map(item => ratio([item.part], [normalizer]));
  const total = quantity(normalized.reduce((sum, part) => sum + part, 0), '组分总比例');
  if (percentages && Math.abs(total - 1) > 1e-10) throw new Error('百分比总和应为 100%');
  return parts.map((item, i) => ({ name: item.name, volumeMl: ratio([totalMl, normalized[i]!], [total]) }));
}
