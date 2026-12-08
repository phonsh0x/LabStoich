import { quantity } from '../calculator/quantities';
import { formulaProperties } from '../chemistry/formula';
import { recordedYield, yieldBasisLabels, yieldResultText, type YieldReactantSnapshot, type YieldSetup } from '../history/yield-record';
import type { Experiment } from '../history/experiment';
import type { ReactionRecord } from '../history/workspace';
import { calculateWorkbench, effectiveActual } from './calculation';
import { button, formDialog, node, value } from './project-dialog';
import { displayNumber, numeric, optionalNumber, pick, requiredNumber, searchableCompounds, setControl, type CompoundLoader } from './tool-dialog';

const PRODUCT_TRIGGER_FIELDS = ['product', 'formula', 'productMw', 'productMass', 'automaticProductMmol', 'productMassPurity'] as const;

function buildReactantSnapshot(
  record: ReactionRecord,
  row: ReactionRecord['draft']['reagents'][number],
  basis: 'actual' | 'plan',
  coefficient: number,
  planned: ReturnType<typeof calculateWorkbench> | null,
): YieldReactantSnapshot {
  const { draft } = record;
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
  return {
    rowId: row.id, name: row.name, formula: row.formulaSnapshot?.formula ?? '', identity: row.compoundReference?.id ?? '',
    mw: row.mw, effectiveMmol: quantity(amount, '有效投料 mmol'), coefficient, calculationBasis, dose, solution: row.solution ?? null,
  };
}

function defaultOneToOneSetup(record: ReactionRecord, productSource: string): YieldSetup | undefined {
  const { draft } = record;
  const base = draft.reagents.find(row => row.id === draft.baselineReagentId);
  if (!base) return undefined;
  const actual = effectiveActual(base);
  if (actual.value != null) {
    try {
      return {
        basis: 'actual',
        reactants: [buildReactantSnapshot(record, base, 'actual', 1, null)],
        productCoefficient: 1,
        productSource,
      };
    } catch {
      /* 回退到计划投料 */
    }
  }
  if (draft.plan?.baseline || draft.plan?.fixed.some(item => item.rowId === base.id)) {
    try {
      const planned = calculateWorkbench(draft.reagents, draft.baselineReagentId, undefined, draft.plan);
      if (planned.get(base.id)?.mmol != null) {
        return {
          basis: 'plan',
          reactants: [buildReactantSnapshot(record, base, 'plan', 1, planned)],
          productCoefficient: 1,
          productSource,
        };
      }
    } catch {
      /* 无法自动推导时由用户手动调整 */
    }
  }
  return undefined;
}

export function mountReactionYield(form: HTMLFormElement, record: ReactionRecord, read: (data: FormData) => Experiment,
  getSetup: () => YieldSetup | undefined, setSetup: (setup: YieldSetup | undefined) => void,
  load: CompoundLoader, readOnly: boolean, autoFocusYield = false) {
  const panel = node('fieldset'), toolbar = node('div'), summary = node('p'), result = node('output');
  panel.className = 'ls-yield-panel';
  summary.className = 'ls-yield-summary';
  panel.append(node('legend', '自动产率'), summary, result, toolbar);
  toolbar.className = 'project-toolbar';
  result.className = 'chem-tool-result';

  const source = record.experiment.routeSnapshot;
  let productSource = source && source.target.name === record.experiment.product
    && (source.target.formula ?? '') === (record.experiment.formula ?? '')
    && source.target.mw === Number(record.experiment.productMw)
    ? '路线 ' + source.name + ' · 步骤 ' + source.stepId + ' · 已确认产物快照' : undefined;
  let autoCleared = false;
  const defaultSetup = defaultOneToOneSetup(record, productSource ?? '实验详情的产物信息');

  const hasProductInput = (data: FormData) => PRODUCT_TRIGGER_FIELDS.some(key => value(data, key).trim() !== '');

  const activeSetup = (data?: FormData): { setup: YieldSetup | undefined; isDefault: boolean } => {
    const explicit = getSetup();
    if (explicit) return { setup: explicit, isDefault: false };
    if (autoCleared || !defaultSetup) return { setup: undefined, isDefault: false };
    const candidate: YieldSetup = productSource && defaultSetup.productSource !== productSource
      ? { ...defaultSetup, productSource }
      : defaultSetup;
    if (!readOnly && data && hasProductInput(data)) {
      setSetup(candidate);
      return { setup: candidate, isDefault: false };
    }
    return { setup: candidate, isDefault: true };
  };

  const refresh = () => {
    const data = new FormData(form);
    const { setup, isDefault } = activeSetup(data);
    if (!setup) {
      summary.textContent = autoCleared
        ? '已清除自动产率依据，点击「调整计量系数」可重新启用。'
        : '当前基准行缺少有效投料或摩尔质量，补齐后将按 1:1 自动计算，或点击「调整计量系数」选择其他底物。';
      result.textContent = '';
      return;
    }
    const prefix = isDefault ? `默认 1:1（${yieldBasisLabels[setup.basis]}）` : yieldBasisLabels[setup.basis];
    summary.textContent = [prefix, ...setup.reactants.map(r =>
      `${r.name || r.rowId} · 系数 ${r.coefficient} · ${displayNumber(r.effectiveMmol, 'mmol')}`), '产物系数 ' + setup.productCoefficient].join(' / ');
    try { result.textContent = yieldResultText(recordedYield({ ...read(data), yieldSetup: setup })); }
    catch (e) { result.textContent = e instanceof Error ? e.message : String(e); }
  };

  const action = (label: string, execute: () => void | Promise<void>) => button(label, () => {
    void Promise.resolve().then(execute).catch(e => { result.textContent = e instanceof Error ? e.message : String(e); });
  });

  if (!readOnly) {
    form.addEventListener('input', event => {
      const field = event.target;
      if (!(field instanceof HTMLInputElement) || !['product', 'formula', 'productMw'].includes(field.name)) return;
      productSource = '实验详情手动输入';
      const setup = getSetup();
      if (setup) setSetup({ ...setup, productSource });
    });
    const adjust = action('调整计量系数', async () => {
      adjust.disabled = true;
      try {
        const current = getSetup() ?? (autoCleared ? undefined : defaultSetup);
        const setup = await confirmReactionBasis(record, current, productSource, load);
        if (setup) { autoCleared = false; setSetup(setup); refresh(); }
      } finally { adjust.disabled = false; }
    });
    toolbar.append(adjust, action('使用产物分子式算摩尔质量', () => {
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
    }), action('清除自动产率依据', () => { autoCleared = true; setSetup(undefined); refresh(); }));
  }
  toolbar.append(action('复制自动产率', async () => { await navigator.clipboard.writeText(summary.textContent + '\n' + result.textContent); }));

  const received = form.querySelector<HTMLInputElement>('[name="productMass"]');
  const product = received?.closest('fieldset');
  if (received && product) {
    const focusProduct = () => {
      (received.disabled ? product : received).focus({ preventScroll: true });
      product.scrollIntoView({ block: 'start' });
    };
    const entry = button('产物与产率', focusProduct);
    entry.classList.add('experiment-yield-entry');
    product.tabIndex = -1;
    const main = node('div'), extraGrid = node('div');
    main.className = extraGrid.className = 'experiment-product-fields';
    for (const label of product.querySelectorAll(':scope > label')) {
      const primary = label.querySelector('[name="product"], [name="formula"], [name="productMw"], [name="productMass"]');
      (primary ? main : extraGrid).append(label);
    }
    const extraDetails = node('details');
    extraDetails.className = 'ls-yield-extra';
    const manualHint = record.experiment.yield ? `（已记录手动产率 ${record.experiment.yield}%）` : '';
    extraDetails.append(node('summary', `更多选项与手动产率记录${manualHint}`), extraGrid);
    form.querySelector('fieldset')?.before(entry);
    product.append(main, panel, extraDetails);
    if (autoFocusYield) {
      window.requestAnimationFrame(() => {
        if (form.isConnected) focusProduct();
      });
    }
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
    previous?.reactants.find(x => x.rowId === r.id)?.coefficient ?? (!previous && r.id === draft.baselineReagentId ? 1 : ''),
    '参与计量的投料行'));
  const setupFor = (data: FormData) => reactionBasisSetup(record, data,
    productSource ?? previous?.productSource ?? '实验详情的产物信息');
  const confirmed = await formDialog('调整自动产率计量系数', [
    pick('basis', '投料依据', [['actual', '实际投料'], ['plan', '计划投料估算']], previous?.basis === 'plan' ? 'plan' : 'actual'),
    numeric('productCoefficient', '产物计量系数', previous?.productCoefficient ?? 1),
    ...choices,
  ], '确认应用', '默认为当前基准行与产物 1:1；非 1:1 或多底物反应可在此修改各行计量系数。', false,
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
    refresh();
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
  const reactants: YieldReactantSnapshot[] = selected.map(({ row, coefficient }) =>
    buildReactantSnapshot(record, row, basis, coefficient, planned));
  return { basis, reactants, productCoefficient, productSource };
}
