import { solutionDose, solutionUnits, validSolution, type CommercialSolution } from '../calculator/commercial-solution';
import { quantity, ratio } from '../calculator/quantities';
import { calculateWorkbench } from './calculation';
import { findRow, setCommercialSolution, state, type DoseMode, type ReagentRow } from './model';
import { button, formDialog, value } from './project-dialog';
import { displayNumber as show, numeric, optionalNumber, pick, requiredNumber, toolDialog } from './tool-dialog';

const doseMode = (form: FormData): DoseMode => value(form, 'mode') === 'mass' ? 'mass' : 'volume';
const specText = (spec?: CommercialSolution) => spec
  ? `${spec.concentration} ${spec.unit} · 溶液密度 ${show(spec.density, 'g/mL')} · ${spec.source}`
  : '纯试剂计量';
export function openCommercialSolution(row: ReagentRow, blocked: () => boolean) {
  const dialog = toolDialog('商品溶液投料 · ' + (row.name || '未命名试剂'));
  const before = JSON.stringify(row);
  const ensure = () => {
    if (blocked() || findRow(row.id) !== row || JSON.stringify(row) !== before) throw new Error('试剂或编辑状态已变更，请重新确认');
  };
  const persist = async (spec: CommercialSolution | undefined, mode: DoseMode, targetMmol?: number) => {
    ensure();
    const actuals = row.actualMassMg !== null || row.actualVolumeUL !== null
      ? '。已记录的质量与体积会保留，选定计量模式时将按新规格解释实际量'
      : '';
    const plan = targetMmol === undefined ? '' : `。计划有效量 ${show(targetMmol, 'mmol')}`;
    if (!await formDialog('确认应用商品溶液计量', [], '确认应用',
      `${state.reactionName} · ${row.name || row.id}\n原值：${specText(row.solution)} · ${row.mode}\n新值：${specText(spec)} · ${mode}${actuals}${plan}`)) return;
    ensure();
    setCommercialSolution(row.id, spec, mode, targetMmol);
    dialog.close();
  };
  const report = (e: unknown) => { dialog.error.textContent = e instanceof Error ? e.message : String(e); };
  const existing = row.solution;
  dialog.render([
    pick('unit', '瓶签浓度口径', Object.entries(solutionUnits), existing?.unit),
    numeric('concentration', '瓶签浓度', existing?.concentration ?? ''),
    numeric('density', '对应商品溶液密度（g/mL，可留空）', existing?.density ?? ''),
    { key: 'source', label: '规格来源（瓶签、批次或检测记录）', value: existing?.source ?? '' },
    pick('mode', '实际投料录入口径', [['volume', '商品溶液总体积（µL）'], ['mass', '商品溶液总质量（mg）']], existing ? row.mode : 'volume'),
    numeric('target', '有效溶质目标（可选）'),
    pick('targetUnit', '目标单位', [['mmol', 'mmol'], ['eq', 'eq'], ['solute-mg', '有效溶质 mg']]),
  ], form => {
    const spec: CommercialSolution = { unit: value(form, 'unit') as CommercialSolution['unit'],
      concentration: requiredNumber(form, 'concentration', '瓶签浓度'), density: optionalNumber(form, 'density', '溶液密度') ?? null,
      source: value(form, 'source').trim() };
    if (!validSolution(spec)) throw new Error('请核对浓度、溶液密度和规格来源，质量分数最大为 100%');
    const mode = doseMode(form);
    const amount = optionalNumber(form, 'target', '目标有效量');
    const targetUnit = value(form, 'targetUnit');
    const lines = [specText(spec), '有效成分采用瓶签浓度，纯度字段仅保留原记录。'];
    let targetMmol: number | undefined;
    const addDose = (label: string, result: ReturnType<typeof solutionDose>) => {
      lines.push(label + ' ' + show(result.mmol, 'mmol'), '有效溶质 ' + show(result.soluteMg, 'mg'),
        '溶液总质量 ' + show(result.massMg, 'mg'), '溶液体积 ' + show(result.volumeUL, 'μL'));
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
      targetMmol = result.mmol ?? undefined;
    }
    const actual = mode === 'mass' ? row.actualMassMg : row.actualVolumeUL;
    if (actual !== null) {
      try { addDose('已录实际投料推算', solutionDose(spec, row.mw, { unit: mode === 'mass' ? 'mg' : 'uL', value: actual })); }
      catch (e) { lines.push(e instanceof Error ? e.message : String(e)); }
    }
    const actions = [button('仅应用规格…', () => void persist(spec, mode).catch(report))];
    if (targetMmol !== undefined) actions.push(button('应用规格及计划量…', () => void persist(spec, mode, targetMmol).catch(report)));
    return { text: lines.join('\n'), actions };
  }, '质量模式使用溶液总质量，体积模式使用溶液体积。混合浓度与密度须来自同一商品规格。');
  if (existing) dialog.buttons.append(button('移除商品溶液规格…', () => void persist(undefined, row.mode).catch(report)));
  dialog.open();
}
