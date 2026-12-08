import { quantitativeRole, roles } from '../../structure-import/session';
import type { Role, StepDecision, StructureImportSession } from '../../structure-import/session';
import { node } from '../project-dialog';
import type { CommitFeedback } from './material-view';

interface StepViewActions { commit(action: () => void, message: CommitFeedback): void }
export function renderStep(session: StructureImportSession, step: StepDecision, actions: StepViewActions) {
  const area = node('section'), original = step.evidence;
  const origin = { references: 'CDXML 明确引用', layout: '布局推断', manual: '人工新增' };
  area.className = 'structure-step';
  area.append(node('h3', '步骤 ' + step.id), node('p', origin[step.origin] + ' · '
    + (step.relation === 'confirmed' ? '已就绪' : '待确认')));
  if (original) {
    const names = (ids: string[]) => ids.map(id => session.values(id).name).join(' + ') || '待选择';
    area.append(node('p', '原图候选 ' + names(original.reactants) + ' → ' + names(original.products)));
    for (const note of original.above) area.append(node('p', '箭头上方 · ' + note));
    for (const note of original.below) area.append(node('p', '箭头下方 · ' + note));
    for (const [label, ids] of [['上方结构', original.aboveStructures], ['下方结构', original.belowStructures]] as const) {
      if (ids.length) area.append(node('p', label + ' · ' + names(ids)));
    }
    const warnings = node('ul');
    warnings.className = 'structure-diagnostics';
    for (const issue of original.issues) warnings.append(node('li', issue));
    if (warnings.children.length) area.append(warnings);
  }
  for (const link of session.document.links) {
    if (link.from === step.id) area.append(node('p', '原图共用对象候选 · 后续步骤 ' + link.to));
    if (link.to === step.id) area.append(node('p', '原图共用对象候选 · 前序步骤 ' + link.from));
  }
  const form = node('form'), assignments = node('div');
  form.setAttribute('aria-label', '步骤角色');
  assignments.className = 'structure-role-list';
  const ordered = [...session.document.structures].sort((a, b) => Number(Boolean(step.roles[b.id])) - Number(Boolean(step.roles[a.id])));
  const controls = new Map<string, HTMLSelectElement>();
  for (const item of ordered) {
    const objectName = '对象 ' + item.id, name = session.values(item.id).name;
    const label = node('label', name === objectName ? objectName : name + ' · ' + objectName);
    const select = node('select');
    select.add(new Option('未指定', ''));
    for (const [key, value] of Object.entries(roles)) select.add(new Option(value, key));
    select.value = step.roles[item.id] ?? '';
    controls.set(item.id, select);
    label.append(select); assignments.append(label);
  }
  const read = () => Object.fromEntries([...controls].filter(([, control]) => control.value)
    .map(([id, control]) => [id, control.value as Role]));
  for (const select of controls.values()) {
    select.onchange = () => {
      const next = read();
      const canConfirm = Object.values(next).filter(role => role === 'target').length === 1
        && Object.values(next).some(quantitativeRole)
        && !(step.origin === 'references' && step.evidence?.relationStatus === 'review-required');
      const keepConfirmed = canConfirm && (step.relation === 'confirmed' || step.origin === 'references');
      actions.commit(() => session.updateRoles(step.id, next, keepConfirmed),
        keepConfirmed ? '已更新步骤角色。' : '已更新步骤角色。');
    };
  }
  form.append(assignments);
  if (step.relation !== 'confirmed') {
    const confirm = node('button', '确认步骤关系');
    confirm.type = 'submit'; confirm.className = 'btn btn--primary btn--small';
    const toolbar = node('div'); toolbar.className = 'structure-controls';
    toolbar.append(confirm);
    form.append(toolbar);
  }
  form.onsubmit = event => {
    event.preventDefault();
    actions.commit(() => session.updateRoles(step.id, read(), true), '已确认步骤关系和参与角色。');
  };
  area.append(form);
  return area;
}
