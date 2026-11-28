import { reactionVolumeLabels } from '../calculator/reaction-concentration';
import { quantity, ratio } from '../calculator/quantities';
import type { ReactionConcentrationPlan } from '../history/reaction-plan';
import { plannedReactionConcentration } from './plan-concentration';
import { setReactionPlan, state } from './model';
import { button, formDialog, node, value } from './project-dialog';
import { displayNumber as show, numeric, optionalNumber, pick, requiredNumber, toolDialog } from './tool-dialog';

function describe(target: ReactionConcentrationPlan | undefined) {
  if (!target) return '空白';
  const name = state.rows.find(r => r.id === target.referenceRowId)?.name || target.referenceRowId;
  return [name, reactionVolumeLabels[target.basis], target.kind === 'molar' ? show(target.value, 'mol/L') : show(target.value, 'mL'),
    target.liquidRowIds === null ? '未采用体积加和' : '采用体积可加近似，纳入 ' + target.liquidRowIds.length + ' 行'].join(' · ');
}

export function openReactionConcentration(blocked: () => boolean) {
  const dialog = toolDialog('反应浓度与溶剂用量');
  const current = state.plan?.concentration;
  const rows = state.rows;
  const before = JSON.stringify([state.reactionName, state.baseReagentId, state.plan, rows]);
  const ensure = () => {
    if (blocked() || rows !== state.rows || before !== JSON.stringify([state.reactionName, state.baseReagentId, state.plan, state.rows])) {
      throw new Error('工作台或编辑状态已变化，请重新计算');
    }
  };
  const apply = async (plan?: ReactionConcentrationPlan, calculation?: string) => {
    ensure();
    if (!await formDialog('确认反应浓度计划', [], '确认应用',
      `${state.reactionName}\n原值：${describe(current)}\n新值：${describe(plan)}${calculation ? '\n' + calculation : ''}`)) return;
    ensure();
    const { concentration: _, ...old } = state.plan ?? { baseline: null, fixed: [] };
    setReactionPlan(plan ? { ...old, concentration: plan } : old.baseline || old.fixed.length ? old : null);
    dialog.close();
  };
  const report = (e: unknown) => { dialog.error.textContent = e instanceof Error ? e.message : String(e); };
  dialog.render([
    pick('reference', '参考底物行', rows.map((row, i) => [row.id, `第 ${i + 1} 行 ${row.name || '未命名试剂'}`]),
      current?.referenceRowId ?? state.baseReagentId ?? undefined),
    numeric('mmol', '手动参考 mmol（可选，仅作临时计算）'),
    pick('basis', '反应浓度的体积口径', Object.entries(reactionVolumeLabels), current?.basis),
    pick('kind', '已知参数', [['molar', '目标反应浓度'], ['volume', '目标体积']], current?.kind),
    numeric('value', '目标数值', current ? current.value : ''),
    pick('concentrationUnit', '浓度单位', [['M', 'mol/L'], ['mM', 'mmol/L']]),
    pick('volumeUnit', '体积单位', [['mL', 'mL'], ['uL', 'μL'], ['L', 'L']]),
    pick('additive', '最终体系体积口径', [['off', '只计算目标体积或目标浓度'], ['on', '采用体积可加近似估算补充溶剂']],
      current?.liquidRowIds != null ? 'on' : 'off'),
  ], form => {
    const kind = value(form, 'kind') === 'volume' ? 'volume' : 'molar';
    const basis = value(form, 'basis') === 'solvent' ? 'solvent' : 'final';
    const additive = value(form, 'additive') === 'on';
    const input = quantity(requiredNumber(form, 'value', '目标数值'), '目标数值');
    const volumeScale = value(form, 'volumeUnit') === 'L' ? 1000 : value(form, 'volumeUnit') === 'uL' ? 0.001 : 1;
    const liquidRowIds = additive ? form.getAll('liquid').map(String) : null;
    const target: ReactionConcentrationPlan = { kind, basis, liquidRowIds, referenceRowId: value(form, 'reference'),
      value: ratio([input, kind === 'volume' ? volumeScale : value(form, 'concentrationUnit') === 'mM' ? 0.001 : 1]) };
    const manual = optionalNumber(form, 'mmol', '临时参考 mmol');
    if (additive && basis !== 'final') throw new Error('补充溶剂估算请使用最终体系总体积口径');
    const result = plannedReactionConcentration(rows, state.baseReagentId, state.plan, target, manual);
    const lines = [manual === undefined ? '工作台计划参考底物 ' + show(result.reactionMmol, 'mmol') : '手动参考底物 ' + show(result.reactionMmol, 'mmol'),
      '参考底物浓度 ' + show(result.molar, 'mol/L'), reactionVolumeLabels[basis] + ' ' + show(result.volumeMl, 'mL'),
      ...(additive ? ['采用体积可加近似',
        ...result.liquidEntries.map(row => (row.kind === 'solution' ? '商品溶液' : '液体原料') + ' · ' + row.name + ' ' + show(row.ml, 'mL')),
        '所选液体投料体积之和 ' + show(result.liquidMl, 'mL'), '估算补充溶剂 ' + show(result.supplementMl, 'mL')] : []),
      ...(result.tooSmall ? ['目标总体积小于所选液体投料体积之和，无法通过继续加溶剂达到目标。'] : []),
      ...(result.missing.length ? ['以下已选液体缺少适用体积，无法估算补加量：' + result.missing.join('、')] : []),
    ];
    const text = lines.join('\n');
    return { text, actions: blocked() || result.tooSmall || manual !== undefined || result.missing.length
      ? [] : [button('保存反应浓度计划…', () => void apply(target, text).catch(report))] };
  }, '未填写手动参考量时，使用工作台计划有效量。保留目标浓度可在调整规模后重新推算总体积。');
  const included = node('fieldset');
  included.className = 'chem-ion-options';
  included.append(node('legend', '参与体积加和的液体投料行'));
  for (const [index, row] of rows.entries()) {
    const label = node('label'), control = node('input');
    control.type = 'checkbox'; control.name = 'liquid'; control.value = row.id;
    control.checked = current?.liquidRowIds?.includes(row.id) ?? false;
    label.append(control, document.createTextNode(`第 ${index + 1} 行 ${row.name || '未命名试剂'}${row.solution ? '（商品溶液）' : ''}`));
    included.append(label);
  }
  dialog.inputs.append(included);
  if (current && !blocked()) dialog.buttons.append(button('移除浓度计划…', () => void apply().catch(report)));
  dialog.open();
}
