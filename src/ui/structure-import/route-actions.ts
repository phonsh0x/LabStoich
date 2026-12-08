import type { StructureRoute } from '../../history/structure-route';
import type { Project, ReactionRecord } from '../../history/workspace';
import { stepMaterials } from '../../structure-import/route-experiment';
import { quantitativeRole, roles, type StepDecision, type StructureConfirmationSnapshot, type StructureImportSession } from '../../structure-import/session';
import { button, node } from '../project-dialog';
import type { CommitFeedback } from './material-view';

export interface RouteEditor {
  projects(): readonly Project[];
  blocked(): string | null;
  save(session: StructureConfirmationSnapshot, projectId: string, name: string, previous: StructureRoute | null): Promise<StructureRoute>;
  create(route: StructureRoute, stepId: string, ids: readonly string[], requestId: string): Promise<void>;
  experiments(routeId: string, stepId: string): readonly ReactionRecord[];
  openExperiment(record: ReactionRecord): void;
}
export interface RouteEditorStart {
  editor: RouteEditor;
  projectId?: string;
  stored?: { summary: StructureRoute; snapshot: StructureConfirmationSnapshot };
}

export function routeStepActions(session: StructureImportSession, step: StepDecision, route: StructureRoute | null, editor: RouteEditor,
  writeBlock: string | null, commit: (change: () => void, message: CommitFeedback) => void,
  create: (ids: string[]) => void, open: (record: ReactionRecord) => void) {
  const section = node('section');
  section.className = 'structure-route-actions';
  if (route) {
    const records = editor.experiments(route.id, step.id);
    section.append(node('h3', '关联实验 · ' + records.length));
    for (const record of records) section.append(button(record.draft.reactionName + (record.archived ? ' · 已归档' : ''),
      () => open(record)));
  }
  if (step.relation === 'confirmed') {
    const eligible = session.allSteps().filter(candidate => candidate.id !== step.id && candidate.relation === 'confirmed')
      .flatMap(candidate => {
        const targetId = Object.keys(candidate.roles).find(id => candidate.roles[id] === 'target');
        if (!targetId) return [];
        try { return [{ stepId: candidate.id, target: session.calculationMaterial(targetId) }]; }
        catch { return []; }
      });
    const consumers = Object.entries(step.roles).filter(([id, role]) => quantitativeRole(role) && !session.candidate(id).decision.excluded);
    const links = session.intermediates().filter(link => link.toStepId === step.id);
    if (links.length || eligible.length && consumers.length) {
      const linkGroup = node('fieldset');
      linkGroup.disabled = writeBlock !== null;
      linkGroup.append(node('legend', '复用上游产物信息'));
      for (const link of links) {
        const item = node('p', '对象 ' + link.toMaterialId + ' · 步骤 ' + link.fromStepId + ' · ' + link.material.name + ' · ' + link.material.mw + ' g/mol');
        item.append(button('取消复用', () => commit(() => session.unlinkIntermediate(step.id, link.toMaterialId), '已取消此对象的中间体复用。')));
        linkGroup.append(item);
      }
      if (eligible.length && consumers.length) {
        const upstream = node('select'), downstream = node('select');
        const sourceLabel = node('label', '上游产物'), targetLabel = node('label', '当前步骤原料');
        upstream.add(new Option('请选择', ''));
        for (const item of eligible) upstream.add(new Option('步骤 ' + item.stepId + ' · ' + item.target.name + ' · ' + item.target.mw + ' g/mol', item.stepId));
        downstream.add(new Option('请选择', ''));
        for (const [id] of consumers) downstream.add(new Option('对象 ' + id + ' · ' + session.values(id).name, id));
        sourceLabel.append(upstream); targetLabel.append(downstream);
        linkGroup.append(sourceLabel, targetLabel, button('确认复用中间体', () => commit(() => {
          if (!upstream.value || !downstream.value) throw new Error('请选择上游产物和当前步骤的原料，再确认两者在本路线中的对应关系。');
          session.reuseIntermediate(upstream.value, step.id, downstream.value);
        }, '已确认上游产物与本步骤原料的对应关系并复用化合物信息。')));
      }
      section.append(linkGroup);
    }
  }
  const materialGroup = node('fieldset'), legend = node('legend', '从此步骤新建实验');
  materialGroup.append(legend);
  try {
    const { target, reactants } = stepMaterials(session, step.id, false);
    materialGroup.append(node('p', '目标产物 · ' + target.name + ' · ' + target.mw + ' g/mol'));
    const checked: HTMLInputElement[] = [];
    const anyQuantitative = reactants.some(item => quantitativeRole(item.role) && item.material);
    for (const entry of reactants) {
      if (!entry.material) {
        const issue = node('p', entry.name + ' · ' + entry.problem);
        issue.className = 'structure-block-note';
        materialGroup.append(issue);
        continue;
      }
      const item = node('input'); item.type = 'checkbox'; item.value = entry.id;
      item.checked = quantitativeRole(entry.role) || !anyQuantitative && checked.length === 0;
      const label = node('label');
      label.append(item, document.createTextNode(entry.material.name + '（' + roles[entry.role] + '）· ' + entry.material.mw + ' g/mol'
        + (entry.from ? ' · 复用步骤 ' + entry.from : '')));
      checked.push(item); materialGroup.append(label);
    }
    const action = button('新建实验并打开投料表', () => create(checked.filter(item => item.checked).map(item => item.value)));
    action.className = 'btn btn--primary btn--small';
    action.dataset.routeCreate = String(checked.length > 0);
    action.disabled = writeBlock !== null || !checked.length;
    materialGroup.append(action);
  } catch (error) {
    const note = node('p', error instanceof Error ? error.message : '需要完成材料确认。');
    note.className = 'structure-block-note';
    materialGroup.append(note);
  }
  section.append(materialGroup);
  return section;
}
