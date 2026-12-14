import { solutionDose, solutionUnits, validSolution, type CommercialSolution } from '../calculator/commercial-solution';
import { quantity, ratio } from '../calculator/quantities';
import { calculateWorkbench } from './calculation';
import { findRow, setCommercialSolution, setMessage, state, type DoseMode, type ReagentRow } from './model';
import { button, value } from './project-dialog';
import { displayNumber as show, numeric, optionalNumber, pick, requiredNumber, toolDialog } from './tool-dialog';

const DEFAULT_SPEC_SOURCE = '瓶签标注';
const doseMode = (form: FormData): DoseMode => value(form, 'mode') === 'mass' ? 'mass' : 'volume';
const modeLabel = (mode: DoseMode) => mode === 'mass' ? '质量口径（mg）' : '体积口径（µL）';
const specText = (spec?: CommercialSolution) => spec
  ? `${spec.concentration} ${spec.unit} · 溶液密度 ${show(spec.density, 'g/mL')} · ${spec.source}`
  : '纯试剂计量';

export function openCommercialSolution(row: ReagentRow, blocked: () => boolean) {
  const dialog = toolDialog('商品溶液投料 · ' + (row.name || '未命名试剂'));
  const before = JSON.stringify(row);
  const ensure = () => {
    if (blocked() || findRow(row.id) !== row || JSON.stringify(row) !== before) {
      throw new Error('试剂或编辑状态已变更，请重新打开后确认');
    }
  };

  const evaluate = (form: FormData) => {
    const source = value(form, 'source').trim() || DEFAULT_SPEC_SOURCE;
    const spec: CommercialSolution = {
      unit: value(form, 'unit') as CommercialSolution['unit'],
      concentration: requiredNumber(form, 'concentration', '瓶签浓度'),
      density: optionalNumber(form, 'density', '溶液密度') ?? null,
      source,
    };
    if (!validSolution(spec)) throw new Error('请核对浓度、溶液密度和规格来源，质量分数最大为 100%');
    const mode = doseMode(form);
    const amount = optionalNumber(form, 'target', '目标有效量');
    const targetUnit = value(form, 'targetUnit');
    const lines = [
      `${specText(spec)} · ${modeLabel(mode)}`,
      '有效成分采用瓶签浓度，纯度字段仅保留原记录。',
    ];
    let targetMmol: number | undefined;
    const addDose = (label: string, result: ReturnType<typeof solutionDose>) => {
      lines.push(
        label + ' ' + show(result.mmol, 'mmol'),
        '有效溶质 ' + show(result.soluteMg, 'mg'),
        '溶液总质量 ' + show(result.massMg, 'mg'),
        '溶液体积 ' + show(result.volumeUL, 'μL'),
      );
    };
    if (amount !== undefined) {
      let goal = quantity(amount, '目标用量');
      if (targetUnit === 'eq') {
        if (row.id === state.baseReagentId) throw new Error('基准行请使用有效 mmol 或有效溶质质量');
        const base = findRow(state.baseReagentId ?? '');
        const calculated = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan).get(base?.id ?? '');
        goal = ratio([goal, quantity(calculated?.mmol, '基准行有效量')], [quantity(base?.eq, '基准行当量')]);
      }
      const result = solutionDose(spec, row.mw, { unit: targetUnit === 'solute-mg' ? 'solute-mg' : 'mmol', value: goal });
      addDose('计划有效量', result);
      if (result.mmol === null) {
        throw new Error('请先在投料表填写溶质的平均摩尔质量，再应用有效溶质质量目标。');
      }
      targetMmol = result.mmol;
    }
    const actual = mode === 'mass' ? row.actualMassMg : row.actualVolumeUL;
    if (actual !== null) {
      try {
        addDose('已录实际投料推算', solutionDose(spec, row.mw, { unit: mode === 'mass' ? 'mg' : 'uL', value: actual }));
      } catch (e) {
        lines.push(e instanceof Error ? e.message : String(e));
      }
    }
    return { spec, mode, targetMmol, text: lines.join('\n') };
  };

  const existing = row.solution;
  dialog.render([
    pick('unit', '瓶签浓度口径', Object.entries(solutionUnits), existing?.unit),
    numeric('concentration', '瓶签浓度', existing?.concentration ?? ''),
    numeric('density', '对应商品溶液密度（g/mL，可留空）', existing?.density ?? ''),
    { key: 'source', label: '规格来源（留空默认“瓶签标注”）', value: existing?.source ?? DEFAULT_SPEC_SOURCE },
    pick('mode', '实际投料录入口径', [['volume', '商品溶液总体积（µL）'], ['mass', '商品溶液总质量（mg）']], existing ? row.mode : 'volume'),
    numeric('target', '有效溶质目标（可选）'),
    pick('targetUnit', '目标单位', [['mmol', 'mmol'], ['eq', 'eq'], ['solute-mg', '有效溶质 mg']]),
  ], () => ({ text: '' }), '输入瓶签浓度即实时预览换算结果；留空规格来源自动记为“瓶签标注”。质量口径使用溶液总质量，体积口径使用溶液总体积。');

  const submitBtn = dialog.controls.querySelector<HTMLButtonElement>('button[type="submit"]');
  const copyBtn = [...dialog.controls.querySelectorAll<HTMLButtonElement>('button')].find(btn => btn.textContent === '复制结果');
  if (submitBtn) submitBtn.textContent = '应用到当前行';

  const preview = (showEmptyError = false) => {
    const data = new FormData(dialog.form);
    const rawConc = value(data, 'concentration').trim();
    if (!rawConc && !showEmptyError) {
      dialog.error.textContent = '';
      dialog.output.textContent = '输入瓶签浓度后将实时显示有效溶质与溶液体积/质量换算预览。';
      if (copyBtn) copyBtn.disabled = true;
      return;
    }
    try {
      const evaluated = evaluate(data);
      dialog.error.textContent = '';
      dialog.output.textContent = evaluated.text;
      if (copyBtn) copyBtn.disabled = false;
    } catch (e) {
      dialog.output.textContent = '';
      dialog.error.textContent = e instanceof Error ? e.message : String(e);
      if (copyBtn) copyBtn.disabled = true;
    }
  };

  dialog.form.oninput = () => preview(false);
  dialog.form.onchange = () => preview(false);
  dialog.form.onsubmit = event => {
    event.preventDefault();
    try {
      ensure();
      const { spec, mode, targetMmol } = evaluate(new FormData(dialog.form));
      setCommercialSolution(row.id, spec, mode, targetMmol);
      const rowLabel = row.name.trim() || '当前行';
      const planText = targetMmol === undefined ? '' : `，计划有效量 ${show(targetMmol, 'mmol')}`;
      setMessage(`已为「${rowLabel}」应用商品溶液规格（${spec.concentration} ${spec.unit} · ${modeLabel(mode)}${planText}）。`);
      dialog.close();
    } catch (e) {
      dialog.error.textContent = e instanceof Error ? e.message : String(e);
    }
  };

  if (existing) {
    dialog.buttons.append(button('移除商品溶液规格', () => {
      try {
        ensure();
        setCommercialSolution(row.id, undefined, row.mode);
        setMessage(`已移除「${row.name.trim() || '当前行'}」的商品溶液规格。`);
        dialog.close();
      } catch (e) {
        dialog.error.textContent = e instanceof Error ? e.message : String(e);
      }
    }));
  }

  preview(false);
  dialog.open();
}
