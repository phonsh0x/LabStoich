import { quantity, ratio } from '../calculator/quantities';
import { convertConcentration, concentrationUnits, dilution, dilutionSeries, mixVolumes, prepareSolution, volumeMl,
  type ConcentrationContext, type ConcentrationUnit, type Concentration } from '../calculator/solution-tools';
import { button, value, type Field } from './project-dialog';
import { displayNumber as show, numeric, requiredNumber, optionalNumber, pick, searchableCompounds, setControl, toolDialog, type CompoundLoader } from './tool-dialog';

const units = concentrationUnits.map((unit): [string, string] => [unit, unit]);
const volumes: [string, string][] = [['mL', 'mL'], ['μL', 'μL'], ['L', 'L']];
const concUnit = (key: string, label: string, unit: ConcentrationUnit = 'mM') => pick(key, label, units, unit);
const readUnit = (form: FormData, key: string) => value(form, key) as ConcentrationUnit;
const readConcentration = (form: FormData, key: string, label: string): Concentration =>
  ({ value: requiredNumber(form, key, label), unit: readUnit(form, key + 'Unit') });
const contextFields = (solutionLabel = '适用溶液密度（g/mL，w/w 时必填）') => [
  numeric('mw', '平均摩尔质量（g/mol，进行摩尔与质量换算时必填）'),
  numeric('solutionDensity', solutionLabel), numeric('soluteDensity', '纯溶质密度（g/mL，v/v 跨口径时必填）'),
];
const readContext = (form: FormData): ConcentrationContext => ({
  mw: optionalNumber(form, 'mw', '平均摩尔质量'), solutionDensity: optionalNumber(form, 'solutionDensity', '溶液密度'),
  soluteDensity: optionalNumber(form, 'soluteDensity', '纯溶质密度'),
});
const amountFields = (key: string, label: string) => [numeric(key, label), pick(key + 'Unit', label + '单位', volumes)];
const getMl = (form: FormData, key: string) => {
  const n = optionalNumber(form, key, '体积');
  return n === undefined ? undefined : volumeMl(n, value(form, key + 'Unit'));
};

export function openSolutionTool(load: CompoundLoader, exit: () => void) {
  const dialog = toolDialog('溶液配制与稀释', exit);
  function catalog() {
    const entry = button('从化合物库选取', () => {
      if (dialog.inputs.querySelector('datalist')) return;
      void searchableCompounds(dialog.inputs, load, compound => {
        setControl(dialog.form, 'name', compound.preferredName);
        setControl(dialog.form, 'mw', compound.averageMolarMass?.value);
        dialog.clear();
      }).catch(e => { dialog.error.textContent = e instanceof Error ? e.message : String(e); });
    });
    dialog.inputs.prepend(entry);
  }
  const prepare = (target: 'mass' | 'concentration' | 'volume') => {
    const fields: Field[] = [{ key: 'name', label: '化合物名称（可选）' }, ...contextFields(),
      numeric('purity', '试剂质量纯度（%，留空按 100% 计算）'), numeric('reagentDensity', '液体试剂密度（g/mL，仅用于液体原料体积）')];
    if (target !== 'concentration') fields.push(numeric('desired', '目标浓度'), concUnit('desiredUnit', '目标浓度单位'));
    if (target !== 'volume') fields.push(...amountFields('volume', '最终定容体积'));
    if (target !== 'mass') fields.push(numeric('mass', '实际试剂质量'), pick('massUnit', '质量单位', [['mg', 'mg'], ['g', 'g']]));
    if (target === 'concentration') fields.push(concUnit('output', '输出浓度单位'));
    dialog.render(fields, form => {
      const context = readContext(form);
      const concentration = target === 'concentration' ? undefined : readConcentration(form, 'desired', '目标浓度');
      const finalMl = target === 'volume' ? undefined : quantity(getMl(form, 'volume'), '最终定容体积');
      const massMg = target === 'mass' ? undefined : ratio([requiredNumber(form, 'mass', '实际试剂质量'), value(form, 'massUnit') === 'g' ? 1000 : 1]);
      const input = target === 'mass' ? { concentration: concentration!, volumeMl: finalMl! }
        : target === 'volume' ? { concentration: concentration!, massMg: massMg! } : { volumeMl: finalMl!, massMg: massMg! };
      const result = prepareSolution(input, concentration?.unit ?? readUnit(form, 'output'), context,
        optionalNumber(form, 'purity', '试剂质量纯度'), optionalNumber(form, 'reagentDensity', '液体原料密度'));
      return { text: [value(form, 'name'), '目标溶液浓度 ' + show(result.concentration, result.outputUnit),
        '最终定容至 ' + show(result.finalMl, 'mL'), '纯溶质质量 ' + show(result.pureMassMg, 'mg'),
        '实际试剂质量 ' + show(result.massMg, 'mg'),
        result.reagentMl === null ? '' : '液体原料体积 ' + show(result.reagentMl, 'mL')].filter(Boolean).join('\n') };
    }, '按质量纯度修正，HPLC 面积纯度需另有独立质量证据。溶解或混合后定容至指定体积。');
    catalog();
  };
  const conversion = () => {
    dialog.render([numeric('from', '已知浓度'), concUnit('fromUnit', '已知浓度单位'),
      concUnit('targetUnit', '换算单位', 'g/L'), ...contextFields()], form => ({
      text: show(convertConcentration(readConcentration(form, 'from', '已知浓度'), readUnit(form, 'targetUnit'), readContext(form)),
        readUnit(form, 'targetUnit')),
    }), '% w/v 以 g/100 mL 表示。% w/w 以 g/100 g 表示。% v/v 以 mL/100 mL 表示。');
    catalog();
  };
  const stock = () => {
    dialog.render([
      numeric('stock', '母液浓度（可留空求解）'), concUnit('stockUnit', '母液浓度单位'),
      numeric('target', '目标浓度（可留空求解）'), concUnit('targetUnit', '目标浓度单位'),
      ...amountFields('take', '母液移取体积（可留空求解）'), ...amountFields('final', '最终定容体积（可留空求解）'),
      numeric('factor', '稀释倍数（可留空求解）'),
      ...contextFields('母液密度（g/mL，母液 w/w 时必填）'), numeric('targetDensity', '目标溶液密度（g/mL，目标 w/w 时必填）'),
    ], form => {
      const from = readContext(form), to = { ...from, solutionDensity: optionalNumber(form, 'targetDensity', '目标溶液密度') };
      const fromUnit = readUnit(form, 'stockUnit'), toUnit = readUnit(form, 'targetUnit');
      const common = fromUnit === '% w/w' || toUnit === '% w/w' ? 'g/L' : fromUnit;
      const a = optionalNumber(form, 'stock', '母液浓度'), b = optionalNumber(form, 'target', '目标浓度');
      const result = dilution(a === undefined ? undefined : convertConcentration({ value: a, unit: fromUnit }, common, from),
        b === undefined ? undefined : convertConcentration({ value: b, unit: toUnit }, common, to),
        getMl(form, 'take'), getMl(form, 'final'), optionalNumber(form, 'factor', '稀释倍数'));
      const format = (n: number | null, unit: ConcentrationUnit, context: ConcentrationContext) =>
        show(n === null ? null : convertConcentration({ value: n, unit: common }, unit, context), unit);
      return { text: ['母液浓度 ' + format(result.stock, fromUnit, from), '目标浓度 ' + format(result.target, toUnit, to),
        '移取母液 ' + show(result.takeMl, 'mL'), '最终定容至 ' + show(result.finalMl, 'mL'), '稀释倍数 ' + show(result.factor)].join('\n') };
    }, '溶质守恒 C₁V₁ = C₂V₂。不同口径会先换算为可比较的体积浓度。');
    catalog();
  };
  const series = () => dialog.render([
    numeric('stock', '母液浓度'), concUnit('unit', '浓度单位（所有级别共用）'),
    { key: 'targets', label: '目标浓度列表（逗号或换行分隔）', kind: 'textarea' },
    numeric('factor', '等倍梯度倍数（仅用于空白列表）'), numeric('count', '等倍梯度数量'),
    ...amountFields('volume', '每份留样体积'), numeric('min', '可靠移液体积下限（μL）'),
    numeric('solutionDensity', '各级确认相同的密度（g/mL，w/w 时必填）'),
    pick('mode', '稀释方式', [['parallel', '分别从同一母液稀释'], ['serial', '连续逐级稀释']]),
  ], form => {
    const unit = readUnit(form, 'unit'), stock = requiredNumber(form, 'stock', '母液浓度');
    const targets = value(form, 'targets').trim() ? value(form, 'targets').trim().split(/[\n,，\s]+/u).map(Number) : [];
    if (!targets.length) {
      const factor = requiredNumber(form, 'factor', '梯度倍数'), count = requiredNumber(form, 'count', '梯度数量');
      if (factor <= 1 || !Number.isInteger(count) || count < 1 || count > 100) throw new Error('梯度倍数须大于 1，数量须为 1–100 的整数');
      let current = stock;
      for (let i = 0; i < count; i++) { current = ratio([current], [factor]); targets.push(current); }
    }
    const min = optionalNumber(form, 'min', '可靠移液体积下限') ?? 0;
    const ctx = { solutionDensity: optionalNumber(form, 'solutionDensity', '各级溶液密度') };
    const common = unit === '% w/w' ? 'g/L' : unit;
    const normalize = (n: number) => convertConcentration({ value: n, unit }, common, ctx);
    const trace = dilutionSeries(normalize(stock), targets.map(normalize), quantity(getMl(form, 'volume'), '每份留样体积'),
      value(form, 'mode') === 'serial', ratio([min], [1000]));
    const table = [['样品', '来源', `目标浓度（${unit}）`, '倍数', '移取（mL）', '定容（mL）', '留样（mL）', '提示'],
      ...trace.map((row, i) => [row.sample, row.source, targets[i]!, row.factor, row.takeMl, row.finalMl, row.remainingMl,
        row.belowMinimum ? '低于下限，请采用中间液或其他配制方式' : ''])];
    return { text: table.map(row => row.map(cell => typeof cell === 'number' ? show(cell) : cell).join('\t')).join('\n'),
      actions: [button('导出 Excel', () => void import('../history/xlsx-export').then(x => x.downloadTable('梯度稀释', table))
        .catch(e => { dialog.error.textContent = String(e); }))] };
  }, '连续稀释从最后一级倒推，定容体积包括供下一级取样的用量。w/w 仅在已确认各级使用相同密度时支持此工具。');

  const mixture = () => dialog.render([
    ...amountFields('volume', '混合前计划体积之和'),
    pick('mode', '比例口径', [['ratio', '体积比例'], ['percent', '体积百分比']]),
    { key: 'parts', label: '每行一个组分及比例，以分号分隔（如：溶剂 A;3）', kind: 'textarea' },
  ], form => {
    const components = value(form, 'parts').trim().split(/\r?\n/).map(line => {
      const [name, part, excess] = line.split(/[;；]/u);
      if (!name?.trim() || !part?.trim() || excess !== undefined) throw new Error('请按“组分;比例”的格式填写');
      return { name: name.trim(), part: Number(part) };
    });
    const result = mixVolumes(quantity(getMl(form, 'volume'), '混合前计划体积之和'), components, value(form, 'mode') === 'percent');
    return { text: result.map(row => row.name + ' ' + show(row.volumeMl, 'mL')).join('\n') };
  }, '按混合前计划体积分配。实际混合后的总体积可能发生变化。');

  const tabs = [
    ['求称取质量', () => prepare('mass')],
    ['求溶液浓度', () => prepare('concentration')],
    ['求定容体积', () => prepare('volume')],
    ['单位换算', conversion],
    ['母液稀释', stock],
    ['梯度稀释', series],
    ['混合溶剂', mixture],
  ] as const;
  const tabButtons = tabs.map(([label, fn]) => {
    const btn = button(label, () => {
      for (const b of tabButtons) b.setAttribute('aria-pressed', String(b === btn));
      fn();
    });
    btn.className = 'ls-tool-tab';
    btn.setAttribute('aria-pressed', 'false');
    return btn;
  });
  dialog.buttons.append(...tabButtons);
  tabButtons[0]!.setAttribute('aria-pressed', 'true');
  prepare('mass'); dialog.open();
}
