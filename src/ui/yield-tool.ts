import { calculateYield, effectiveReactantMmol, type YieldAmount, type YieldMaterial } from '../calculator/yield';
import { quantity, ratio } from '../calculator/quantities';
import { formulaProperties } from '../chemistry/formula';
import { yieldResultText, type YieldSetup } from '../history/yield-record';
import type { Experiment } from '../history/experiment';
import { appendFields, button, node, value, type Field } from './project-dialog';
import { numeric, optionalNumber, pick, requiredNumber, searchableCompounds, setControl, toolDialog, type CompoundLoader } from './tool-dialog';

const amountUnits: [string, string][] = [['mg', 'mg'], ['g', 'g'], ['mmol', 'mmol']];
const fields = (key: string, product: boolean): Field[] => [
  { key: key + ':name', label: product ? '产物名称（可选）' : '原料名称（可选）' },
  { key: key + ':formula', label: '分子式（未填摩尔质量时自动计算）' },
  numeric(key + ':mw', '平均摩尔质量（g/mol）'),
  numeric(key + ':amount', product ? '实际收得量（可留空求理论值）' : '实际投料量'),
  pick(key + ':unit', '有效输入单位', amountUnits),
  numeric(key + ':purity', '质量纯度（%，质量输入时可填）'),
  numeric(key + ':coefficient', '化学计量系数'),
];

interface MaterialInput {
  material: YieldMaterial;
  name: string;
  formula: string;
  identity: string;
  source: string;
}
function readMaterial(form: FormData, key: string, selected: Map<string, { id: string; formula: string; name: string; mw: number | null }>, product: boolean): MaterialInput {
  const raw = value(form, key + ':formula').trim(), name = value(form, key + ':name').trim();
  const rawMw = optionalNumber(form, key + ':mw', '平均摩尔质量');
  const rawAmount = optionalNumber(form, key + ':amount', '实际用量');
  const matched = selected.get(key);
  const id = matched && matched.name === name && matched.formula === raw && (matched.mw ?? undefined) === rawMw ? matched.id : '';
  const mw = rawMw ?? (raw ? quantity(formulaProperties(raw).average, '平均摩尔质量') : undefined);
  if (mw !== undefined) quantity(mw, '平均摩尔质量');
  if (name.length > 1024 || raw.length > 512) throw new Error('名称或分子式过长');
  if (rawAmount === undefined && !product) throw new Error('请填写各原料投料量');
  const unit = value(form, key + ':unit') as YieldAmount['unit'];
  return { material: { id: key, mw, coefficient: requiredNumber(form, key + ':coefficient', '计量系数'),
    amount: rawAmount === undefined ? undefined : { unit, value: rawAmount }, purityPercent: optionalNumber(form, key + ':purity', '质量纯度') },
    name, formula: raw, identity: id, source: id || (rawMw !== undefined ? '手动输入的平均摩尔质量' : raw ? '分子式计算（CIAAW 2024）' : '独立计算器输入') };
}

export function openYieldTool(load: CompoundLoader, apply: (details: Experiment, create: boolean) => Promise<boolean>,
  exit: () => void, prefillMw?: number, prefillFormula?: string) {
  const dialog = toolDialog('产率计算', exit);
  const selected: Parameters<typeof readMaterial>[2] = new Map();
  const inputs: string[] = [];
  let row = 0;
  function materialForm(key: string, product: boolean, redraw: () => void) {
    const group = node('fieldset');
    group.className = 'chem-material';
    const picker = node('div');
    group.append(node('legend', product ? '目标产物' : '参与计量的原料'), picker);
    appendFields(group, fields(key, product));
    group.append(button('从化合物库选取', () => {
      if (picker.querySelector('datalist')) return;
      void searchableCompounds(picker, load, c => {
        const current = { id: c.compoundId, name: c.preferredName, formula: c.molecularFormula ?? '', mw: c.averageMolarMass?.value ?? null };
        selected.set(key, current);
        setControl(dialog.form, key + ':name', current.name);
        setControl(dialog.form, key + ':formula', current.formula);
        setControl(dialog.form, key + ':mw', current.mw);
        redraw();
      }).catch(e => { dialog.error.textContent = String(e); });
    }));
    if (!product) group.append(button('移除此原料', () => {
      if (inputs.length < 2) return;
      inputs.splice(inputs.indexOf(key), 1); selected.delete(key); group.remove(); redraw();
    }));
    return group;
  }
  dialog.render([], form => {
    const reactants = inputs.map(id => readMaterial(form, id, selected, false));
    const product = readMaterial(form, 'product', selected, true);
    const result = calculateYield(reactants.map(r => r.material), product.material);
    const setup: YieldSetup = { basis: 'manual', productCoefficient: product.material.coefficient, productSource: product.source,
      reactants: reactants.map(r => {
        const amount = r.material.amount!;
        const effectiveMmol = effectiveReactantMmol(r.material);
        return { rowId: r.material.id, name: r.name, formula: r.formula, identity: r.identity, mw: r.material.mw ?? null, effectiveMmol,
          coefficient: r.material.coefficient, dose: { ...amount, massPurityPercent: r.material.purityPercent ?? null },
          calculationBasis: `${amount.value} ${amount.unit} · ${r.source}${r.material.purityPercent === undefined ? '' : ' · 质量纯度 ' + r.material.purityPercent + '%'}`, solution: null };
      }) };
    const details: Experiment = { yieldSetup: setup };
    if (product.name) details.product = product.name;
    if (product.formula) details.formula = product.formula;
    if (product.material.mw !== undefined) details.productMw = String(product.material.mw);
    if (product.material.purityPercent !== undefined) details.productMassPurity = String(product.material.purityPercent);
    if (product.material.amount) {
      const { unit, value } = product.material.amount;
      if (unit === 'mmol') details.automaticProductMmol = String(value);
      else details.productMass = String(unit === 'g' ? ratio([value, 1000]) : value);
    }
    const basis = setup.reactants.map(r => `${r.name || r.rowId}　${r.effectiveMmol} mmol，系数 ${r.coefficient}，${r.calculationBasis}`);
    let applying = false;
    const link = (label: string, create: boolean) => button(label, async () => {
      if (applying) return;
      applying = true;
      try {
        if (await apply(details, create)) dialog.error.textContent = create ? '已新建包含产率的反应' : '已关联产率计算结果';
      } catch (e) { dialog.error.textContent = e instanceof Error ? e.message : String(e); }
      finally { applying = false; }
    });
    return { text: [
      yieldResultText(result), '限制性反应物 ' + result.limitingIds.map(id => reactants.find(r => r.material.id === id)?.name || id).join('、'),
      ...basis, '产物系数 ' + setup.productCoefficient, '理论产物量 = 最小（有效投料 mmol ÷ 原料系数）× 产物系数',
    ].join('\n'), actions: [link('关联到已有反应…', false), link('用此结果新建反应…', true)] };
  }, '把确认参与化学计量关系的原料加入计算。mmol 输入应为已确认的有效量。');
  const product = materialForm('product', true, dialog.clear);
  const list = node('div');
  function add() {
    if (inputs.length >= 100) return;
    const key = 'reactant-' + (++row);
    inputs.push(key); list.append(materialForm(key, false, dialog.clear)); dialog.clear();
  }
  dialog.inputs.append(list, button('添加原料', add), product);
  dialog.buttons.append(button('填写 1:1 计量关系', () => {
    if (inputs.length !== 1) { dialog.error.textContent = '请逐一填写多原料的计量系数。'; return; }
    if (!window.confirm('确认参考底物与目标产物的计量关系为 1:1？')) return;
    setControl(dialog.form, inputs[0]! + ':coefficient', 1);
    setControl(dialog.form, 'product:coefficient', 1); dialog.clear();
  }));
  add();
  setControl(dialog.form, 'product:mw', prefillMw);
  setControl(dialog.form, 'product:formula', prefillFormula);
  dialog.open();
}
