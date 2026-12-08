import { prepareCalculation } from '../../structure-import/calculation';
import type { ReadOnlyCalculation } from '../../structure-import/calculation';
import { quantitativeRole } from '../../structure-import/session';
import type { StructureImportSession } from '../../structure-import/session';
import type { YieldAmount } from '../../calculator/yield';
import { appendFields, button, node, value } from '../project-dialog';
import { displayNumber, optionalNumber, requiredNumber } from '../tool-dialog';

export function openCalculation(session: StructureImportSession, stepId: string) {
  const step = session.step(stepId);
  if (step.relation !== 'confirmed') throw new Error('请先确认步骤关系与计量角色。');
  const targetId = Object.keys(step.roles).find(id => step.roles[id] === 'target')!;
  const ids = Object.keys(step.roles).filter(id => quantitativeRole(step.roles[id]!));
  const target = session.calculationMaterial(targetId);
  const materials = ids.map(id => session.materialForStep(stepId, id).material);
  const materialCaption = (item: typeof target) => [item.name, item.formula, displayNumber(item.mw, 'g/mol'),
    ...Object.values(item.form)].filter(Boolean).join(' · ');
  const dialog = node('dialog'), head = node('header'), headLeft = node('div'), heading = node('h2', '只读投料与产率');
  const body = node('div'), targetNote = node('p', '目标产物 · ' + materialCaption(target));
  const form = node('form'), inputs = node('div'), rows = node('div'), output = node('output'), status = node('p');
  const foot = node('footer');
  const formId = 'structure-calc-' + crypto.randomUUID();
  dialog.className = 'ls-dialog structure-calculation';
  dialog.setAttribute('aria-label', '只读投料与产率');
  head.className = 'ls-dialog-head';
  headLeft.className = 'ls-dialog-head-left';
  heading.className = 'ls-dialog-title';
  headLeft.append(heading);
  head.append(headLeft);
  body.className = 'ls-dialog-body structure-calc-body';
  targetNote.className = 'structure-calc-target';
  form.id = formId;
  status.className = 'structure-status';
  status.setAttribute('role', 'status');
  output.className = 'chem-tool-result';
  output.setAttribute('aria-live', 'polite');
  rows.className = 'structure-calc-inputs';
  appendFields(inputs, [
    { key: 'reference', label: '参考底物', choices: [['', '请选择'], ...materials.map(item => [item.id, item.name] as [string, string])] },
    { key: 'productCoefficient', label: '目标产物计量系数', kind: 'number' },
  ]);
  inputs.className = 'structure-calc-top';
  for (const [index, item] of materials.entries()) {
    const group = node('fieldset'), legend = node('legend', materialCaption(item));
    group.append(legend);
    appendFields(group, [
      { key: 'coefficient-' + index, label: '原料计量系数 · ' + item.name, kind: 'number' },
      { key: 'actual-' + index, label: '实际投料 · ' + item.name, kind: 'number' },
      { key: 'unit-' + index, label: '投料单位 · ' + item.name, value: 'mg', choices: [['mg', 'mg'], ['g', 'g'], ['mmol', '有效 mmol']] },
      { key: 'purity-' + index, label: '质量纯度 (%) · ' + item.name, kind: 'number' },
    ]);
    rows.append(group);
  }
  const submit = node('button', '确认计算依据');
  submit.type = 'submit';
  submit.setAttribute('form', formId);
  submit.className = 'btn btn--primary btn--small';
  const bar = node('div'); bar.className = 'ls-dialog-foot-actions structure-controls';
  bar.append(button('关闭计算', () => dialog.close()), submit);
  foot.className = 'ls-dialog-foot ls-dialog-foot--end';
  foot.append(bar);
  const collectedLabel = node('label', '实际收得产物质量 (mg)'), collected = node('input'), plan = node('div');
  collected.type = 'number'; collected.step = 'any'; collected.min = '0'; collected.disabled = true;
  collected.name = 'collected'; collectedLabel.append(collected);
  let basis: ReadOnlyCalculation | null = null;
  const clear = () => { basis = null; collected.value = ''; collected.disabled = true; output.textContent = ''; plan.replaceChildren(); };
  form.oninput = () => { clear(); status.textContent = ''; };
  form.onsubmit = event => {
    event.preventDefault(); clear();
    const data = new FormData(form);
    try {
      basis = prepareCalculation(session, { stepId, referenceId: value(data, 'reference'),
        productCoefficient: requiredNumber(data, 'productCoefficient', '目标产物计量系数'),
        materials: ids.map((id, i) => ({ id, coefficient: requiredNumber(data, 'coefficient-' + i, '原料计量系数'),
          actual: { value: requiredNumber(data, 'actual-' + i, '实际投料'), unit: value(data, 'unit-' + i) as YieldAmount['unit'] },
          purity: optionalNumber(data, 'purity-' + i, '质量纯度') })) });
      const table = node('table'), top = node('thead'), header = node('tr'), body = node('tbody');
      for (const title of ['原料', '实际有效量', '按参考底物计量需用量', '对应纯物质质量']) header.append(node('th', title));
      top.append(header); table.append(top, body);
      for (const item of basis.rows) {
        const row = node('tr');
        for (const cell of [item.name, displayNumber(item.actualMmol, 'mmol'), displayNumber(item.plannedMmol, 'mmol'),
          displayNumber(item.plannedPureMg, 'mg')]) row.append(node('td', cell));
        body.append(row);
      }
      plan.append(table);
      status.textContent = '已确认投料和计量。填写收得质量可更新分离产率。';
      collected.disabled = false; update(); collected.focus();
    } catch (error) { clear(); status.textContent = error instanceof Error ? error.message : '请检查计算依据'; }
  };
  function update() {
    if (!basis) return;
    try {
      if (!collected.validity.valid) throw new Error('请填写有效的收得产物质量');
      const result = collected.value === '' ? basis.theoretical : basis.isolatedYield(collected.valueAsNumber);
      output.textContent = '理论产物 ' + displayNumber(result.theoreticalMassMg, 'mg') + ' · '
        + displayNumber(result.theoreticalMmol, 'mmol')
        + (result.rawPercent === null ? '' : ' · 分离产率 ' + (result.rawPercent === 0 ? '0 %' : displayNumber(result.rawPercent, '%')))
        + (result.over100 ? ' · 收得值超过理论量，请核查。' : '');
    } catch (error) { output.textContent = error instanceof Error ? error.message : '计算失败'; }
  }
  collected.oninput = update;
  form.append(inputs, rows);
  body.append(targetNote, form, status, plan, collectedLabel, output);
  dialog.append(head, body, foot);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog); dialog.showModal();
}
