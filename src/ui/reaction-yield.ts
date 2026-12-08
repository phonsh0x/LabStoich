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
  panel.className = 'ls-yield-panel';
  summary.className = 'ls-yield-summary';
  panel.append(node('legend', '自动产率'), summary, result, toolbar);
  toolbar.className = 'project-toolbar';
  result.className = 'chem-tool-result';
  const refresh = () => {
    const setup = getSetup();
    if (!setup) { summary.textContent = '请先确认投料基准和计量系数。'; result.textContent = ''; return; }
    summary.textContent = [yieldBasisLabels[setup.basis], ...setup.reactants.map(r =>
      `${r.name || r.rowId} · 系数 ${r.coefficient} · ${displayNumber(r.effectiveMmol, 'mmol')}`), '产物系数 ' + setup.productCoefficient].join(' / ');
    try { result.textContent = yieldResultText(recordedYield({ ...read(new FormData(form)), yieldSetup: setup })); }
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
    const confirm = action('确认产率依据', async () => {
      confirm.disabled = true;
      try {
        const setup = await confirmReactionBasis(record, getSetup(), productSource, load);
        if (setup) { setSetup(setup); refresh(); }
      } finally { confirm.disabled = false; }
    });
    toolbar.append(confirm, action('使用产物分子式算摩尔质量', () => {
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
  const received = form.querySelector<HTMLInputElement>('[name="productMass"]');
  const product = received?.closest('fieldset');
  if (received && product) {
    const entry = button('产物与产率', () => {
      (received.disabled ? product : received).focus({ preventScroll: true });
      product.scrollIntoView({ block: 'start' });
    });
    entry.classList.add('experiment-yield-entry');
    product.tabIndex = -1;
    const main = node('div'), extra = node('div');
    main.className = extra.className = 'experiment-product-fields';
    for (const label of product.querySelectorAll(':scope > label')) {
      const primary = label.querySelector('[name="product"], [name="formula"], [name="productMw"], [name="productMass"]');
      (primary ? main : extra).append(label);
    }
    form.querySelector('fieldset')?.before(entry);
    product.append(main, panel, extra);
  } else form.append(panel);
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
  const setupFor = (data: FormData) => reactionBasisSetup(record, data,
    productSource ?? previous?.productSource ?? '实验详情的产物信息');
  const confirmed = await formDialog('确认自动产率的投料依据', [
    pick('basis', '投料依据', [['actual', '实际投料'], ['plan', '计划投料估算']], previous?.basis === 'plan' ? 'plan' : 'actual'),
    numeric('productCoefficient', '产物计量系数', previous?.productCoefficient ?? ''),
    ...choices,
  ], '确认应用', '请填写实际反应的计量系数。若为 1:1，参考底物与产物各填 1。', false,
  setupFor,
  form => {
    const preview = node('output');
    preview.className = 'chem-tool-result';
    preview.setAttribute('aria-label', '投料依据预览');
    const refresh = () => {
      try {
        const { basis, reactants, productCoefficient } = setupFor(new FormData(form));
        preview.textContent = [yieldBasisLabels[basis], ...reactants.map(row =>
          `${row.name || row.rowId}：${row.effectiveMmol} mmol，系数 ${row.coefficient}，${row.calculationBasis}`),
        `产物系数 ${productCoefficient}`].join('\n');
      } catch (error) {
        preview.textContent = error instanceof Error ? error.message : String(error);
      }
    };
    form.append(preview);
    form.addEventListener('input', refresh);
    if (previous) refresh();
    else preview.textContent = '填写系数后可预览投料依据。';
  });
  if (!confirmed) return null;
  const setup = setupFor(confirmed);
  if (setup.reactants.some(row => row.identity && !row.formula)) {
    const catalog = await load();
    for (const row of setup.reactants) {
      if (!row.formula && row.identity) row.formula = catalog.find(item => item.compoundId === row.identity)?.molecularFormula ?? '';
    }
  }
  return setup;
}

function reactionBasisSetup(record: ReactionRecord, data: FormData, productSource: string): YieldSetup {
  const { draft } = record;
  const productCoefficient = quantity(requiredNumber(data, 'productCoefficient', '产物计量系数'), '产物计量系数');
  const basis = value(data, 'basis') === 'plan' ? 'plan' : 'actual';
  const planned = basis === 'plan' ? calculateWorkbench(draft.reagents, draft.baselineReagentId, undefined, draft.plan) : null;
  const selected = draft.reagents.flatMap(row => {
    const coefficient = optionalNumber(data, 'coefficient:' + row.id, `${row.name || row.id} 的系数`);
    return coefficient === undefined ? [] : [{ row, coefficient: quantity(coefficient, '原料化学计量系数') }];
  });
  if (!selected.length || selected.length > 100) throw new Error('请选择 1–100 个参与计算的反应物');
  if (record.experiment.routeSnapshot && !selected.some(({ row }) => row.id === draft.baselineReagentId)) {
    throw new Error('请先在投料表选定参考底物，并填写该行的产率计量系数。');
  }
  const reactants: YieldReactantSnapshot[] = selected.map(({ row, coefficient }) => {
    const actual = basis === 'actual' ? effectiveActual(row) : null;
    const fixed = draft.plan?.fixed.find(item => item.rowId === row.id)?.amount;
    if (basis === 'plan' && !fixed && !draft.plan?.baseline) throw new Error(`${row.name || row.id}：请先保存明确的计划规模或固定用量`);
    const amount = planned ? planned.get(row.id)?.mmol : actual?.value;
    if (amount == null) throw new Error(`${row.name || row.id}：${actual?.issue ?? '计划有效投料缺失'}`);
    const dose: YieldReactantSnapshot['dose'] = basis === 'plan' ? (fixed ?? (row.id === draft.baselineReagentId ? draft.plan?.baseline : null))
      ? { ...(fixed ?? draft.plan!.baseline!), massPurityPercent: null } : { value: amount, unit: 'mmol', massPurityPercent: null }
      : { value: (row.mode === 'mass' ? row.actualMassMg : row.actualVolumeUL)!, unit: row.mode === 'mass' ? 'mg' : 'uL',
        massPurityPercent: !row.solution && row.purityKind === 'mass-percent' ? row.purity : null };
    const calculationBasis = basis === 'plan' ? (fixed ? `固定 ${fixed.value} ${fixed.unit}` : '已保存计划规模与投料当量')
      : `${row.mode === 'mass' ? row.actualMassMg + ' mg' : row.actualVolumeUL + ' μL'} · ${row.solution ? row.solution.source
        : row.purityKind === 'mass-percent' && row.purity !== null ? '质量纯度 ' + row.purity + '%' : '有效量按 100% 质量纯度计算假设'}`;
    return { rowId: row.id, name: row.name, formula: row.formulaSnapshot?.formula ?? '', identity: row.compoundReference?.id ?? '',
      mw: row.mw, effectiveMmol: quantity(amount, '有效投料 mmol'), coefficient, calculationBasis, dose, solution: row.solution ?? null };
  });
  return { basis, reactants, productCoefficient, productSource };
}
