import { quantity } from '../calculator/quantities';
import { formulaProperties } from '../chemistry/formula';
import { recordedYield, yieldBasisLabels, yieldResultText, type YieldReactantSnapshot, type YieldSetup } from '../history/yield-record';
import type { Experiment } from '../history/experiment';
import type { ReactionRecord } from '../history/workspace';
import { calculateWorkbench, effectiveActual } from './calculation';
import { button, formDialog, node, value } from './project-dialog';
import { displayNumber, numeric, optionalNumber, pick, requiredNumber, searchableCompounds, setControl, type CompoundLoader } from './tool-dialog';

export function mountReactionYield(form: HTMLFormElement, record: ReactionRecord, read: (data: FormData) => Experiment,
  getSetup: () => YieldSetup | undefined, setSetup: (setup: YieldSetup | undefined) => void,
  load: CompoundLoader, readOnly: boolean) {
  const panel = node('fieldset'), toolbar = node('div'), summary = node('p'), result = node('output');
  panel.append(node('legend', '自动产率'), summary, result, toolbar);
  toolbar.className = 'project-toolbar';
  result.className = 'chem-tool-result';
  const refresh = () => {
    const setup = getSetup();
    if (!setup) { summary.textContent = '请先确认投料基准和计量系数。'; result.textContent = ''; return; }
    summary.textContent = [yieldBasisLabels[setup.basis], ...setup.reactants.map(r =>
      `${r.name || r.rowId} · 系数 ${r.coefficient} · ${displayNumber(r.effectiveMmol, 'mmol')}`), '产物系数 ' + setup.productCoefficient].join(' / ');
    try { result.textContent = yieldResultText(recordedYield({ ...read(new FormData(form)), yieldSetup: setup }), setup.basis); }
    catch (e) { result.textContent = e instanceof Error ? e.message : String(e); }
  };
  const action = (label: string, execute: () => void | Promise<void>) => button(label, () => {
    void Promise.resolve().then(execute).catch(e => { result.textContent = e instanceof Error ? e.message : String(e); });
  });
  if (!readOnly) {
    const source = record.experiment.routeSnapshot;
    let productSource = source && source.target.name === record.experiment.product
      && (source.target.formula ?? '') === (record.experiment.formula ?? '')
      && source.target.mw === Number(record.experiment.productMw)
      ? '路线 ' + source.name + ' · 步骤 ' + source.stepId + ' · 已确认产物快照' : undefined;
    form.addEventListener('input', event => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement) || !['product', 'formula', 'productMw'].includes(field.name)) return;
      productSource = '实验详情手动输入';
      const setup = getSetup();
      if (setup) setSetup({ ...setup, productSource });
    });
    toolbar.append(action('确认产率依据', async () => {
      const setup = await confirmReactionBasis(record, getSetup(), productSource, load);
      if (setup) { setSetup(setup); refresh(); }
    }), action('使用产物分子式算摩尔质量', () => {
      const formula = value(new FormData(form), 'formula');
      setControl(form, 'productMw', quantity(formulaProperties(formula).average, '产物平均摩尔质量'));
      productSource = '分子式计算（CIAAW 2024）';
      const setup = getSetup();
      if (setup) setSetup({ ...setup, productSource });
      refresh();
    }), action('从化合物库选产物', async () => {
      if (panel.querySelector('datalist')) return;
      await searchableCompounds(panel, load, compound => {
        setControl(form, 'product', compound.preferredName);
        setControl(form, 'formula', compound.molecularFormula);
        setControl(form, 'productMw', compound.averageMolarMass?.value);
        productSource = compound.compoundId;
        const setup = getSetup();
        if (setup) setSetup({ ...setup, productSource });
        refresh();
      });
    }), action('清除自动产率依据', () => { setSetup(undefined); refresh(); }));
  }
  toolbar.append(action('复制自动产率', async () => { await navigator.clipboard.writeText(summary.textContent + '\n' + result.textContent); }));
  const product = [...form.querySelectorAll('fieldset')].find(field => field.querySelector('[name="productMass"]'));
  if (product) product.after(panel);
  else form.append(panel);
  form.addEventListener('input', refresh);
  refresh();
}

async function confirmReactionBasis(record: ReactionRecord, previous: YieldSetup | undefined, productSource: string | undefined,
  load: CompoundLoader): Promise<YieldSetup | null> {
  const { draft } = record;
  const rows = draft.reagents;
  const choices = rows.map((r, i) => numeric('coefficient:' + r.id,
    `第 ${i + 1} 行 ${r.name || '未命名试剂'} 的计量系数（留空不参与）`,
    previous?.reactants.find(x => x.rowId === r.id)?.coefficient ?? '', '参与计量的投料行'));
  const confirmed = await formDialog('确认自动产率的投料依据', [
    pick('basis', '投料依据', [['actual', '实际投料'], ['plan', '计划投料估算']], previous?.basis === 'plan' ? 'plan' : 'actual'),
    numeric('productCoefficient', '产物计量系数', previous?.productCoefficient ?? ''),
    ...choices,
  ], '查看计算依据', '需要 1:1 时，请为参考底物与产物各填 1。系数来自反应化学计量关系。', false,
  data => quantity(requiredNumber(data, 'productCoefficient', '产物计量系数'), '产物计量系数'));
  if (!confirmed) return null;
  const basis = value(confirmed, 'basis') === 'plan' ? 'plan' : 'actual';
  const planned = basis === 'plan' ? calculateWorkbench(rows, draft.baselineReagentId, undefined, draft.plan) : null;
  const selected = rows.flatMap(row => {
    const coefficient = optionalNumber(confirmed, 'coefficient:' + row.id, `${row.name || row.id} 的系数`);
    return coefficient === undefined ? [] : [{ row, coefficient: quantity(coefficient, '原料化学计量系数') }];
  });
  if (!selected.length || selected.length > 100) throw new Error('请选择 1–100 个参与计算的反应物');
  if (record.experiment.routeSnapshot && !selected.some(({ row }) => row.id === draft.baselineReagentId)) {
    throw new Error('请先在投料表选定参考底物，并填写该行的产率计量系数。');
  }
  const catalog = selected.some(({ row }) => row.compoundReference) ? await load() : [];
  const reactants: YieldReactantSnapshot[] = selected.map(({ row, coefficient }) => {
    const actual = basis === 'actual' ? effectiveActual(row) : null;
    const fixed = draft.plan?.fixed.find(item => item.rowId === row.id)?.amount;
    if (basis === 'plan' && !fixed && !draft.plan?.baseline) throw new Error(`${row.name || row.id}：请先保存明确的计划规模或固定用量`);
    const amount = planned ? planned.get(row.id)?.mmol : actual?.value;
    if (amount == null) throw new Error(`${row.name || row.id}：${actual?.issue ?? '计划有效投料缺失'}`);
    const compound = catalog.find(item => item.compoundId === row.compoundReference?.id);
    const dose: YieldReactantSnapshot['dose'] = basis === 'plan' ? (fixed ?? (row.id === draft.baselineReagentId ? draft.plan?.baseline : null))
      ? { ...(fixed ?? draft.plan!.baseline!), massPurityPercent: null } : { value: amount, unit: 'mmol', massPurityPercent: null }
      : { value: (row.mode === 'mass' ? row.actualMassMg : row.actualVolumeUL)!, unit: row.mode === 'mass' ? 'mg' : 'uL',
        massPurityPercent: !row.solution && row.purityKind === 'mass-percent' ? row.purity : null };
    const calculationBasis = basis === 'plan' ? (fixed ? `固定 ${fixed.value} ${fixed.unit}` : '已保存计划规模与投料当量')
      : `${row.mode === 'mass' ? row.actualMassMg + ' mg' : row.actualVolumeUL + ' μL'} · ${row.solution ? row.solution.source
        : row.purityKind === 'mass-percent' && row.purity !== null ? '质量纯度 ' + row.purity + '%' : '有效量按 100% 质量纯度计算假设'}`;
    return { rowId: row.id, name: row.name, formula: row.formulaSnapshot?.formula ?? compound?.molecularFormula ?? '', identity: row.compoundReference?.id ?? '',
      mw: row.mw, effectiveMmol: quantity(amount, '有效投料 mmol'), coefficient, calculationBasis, dose, solution: row.solution ?? null };
  });
  const setup: YieldSetup = { basis, reactants, productCoefficient: requiredNumber(confirmed, 'productCoefficient', '产物计量系数'),
    productSource: productSource ?? previous?.productSource ?? '实验详情的产物信息' };
  const summary = [record.draft.reactionName, yieldBasisLabels[basis], ...reactants.map(r =>
    `${r.name || r.rowId}：${r.effectiveMmol} mmol，系数 ${r.coefficient}，${r.calculationBasis}`),
  `产物系数 ${setup.productCoefficient}`].join(' · ');
  return await formDialog('应用自动产率依据', [], '确认应用', summary) ? setup : null;
}
