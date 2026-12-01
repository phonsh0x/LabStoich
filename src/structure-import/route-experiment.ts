import { allocateName, destination, reactionRecord, type WorkspaceSnapshot } from '../history/workspace';
import type { RouteExperimentSnapshot, StructureRoute } from '../history/structure-route';
import { blankReactionRow, type ReagentRow } from '../ui/model';
import { quantitativeRole, type StructureImportSession } from './session';

export function stepMaterials(session: StructureImportSession, stepId: string) {
  const step = session.step(stepId);
  if (step.relation !== 'confirmed') throw new Error('请先人工确认步骤关系。');
  const participants = Object.entries(step.roles);
  const targetId = participants.find(([, role]) => role === 'target')?.[0];
  if (!targetId) throw new Error('请选择目标产物。');
  const target = session.calculationMaterial(targetId);
  const reactants = participants.filter(([, role]) => quantitativeRole(role)).map(([id, role]) => {
    try { return { id, role, name: session.values(id).name, ...session.materialForStep(stepId, id), problem: null }; }
    catch (error) { return { id, role, name: session.values(id).name, material: null, from: null,
      problem: error instanceof Error ? error.message : '需要确认计量数据' }; }
  });
  return { target, reactants };
}

export function createRouteExperiment(workspace: WorkspaceSnapshot, route: StructureRoute, session: StructureImportSession,
  stepId: string, materialIds: readonly string[], requestId: string, now = new Date()) {
  const existing = workspace.records.find(row => row.id === requestId);
  if (existing) {
    if (existing.route?.routeId !== route.id || existing.route.stepId !== stepId) throw new Error('新实验编号冲突');
    return existing;
  }
  const saved = workspace.head.routes?.find(row => row.id === route.id);
  if (!saved || saved.archived || saved.revision !== route.revision || saved.projectId !== route.projectId || !saved.stepIds.includes(stepId)
    || session.id !== saved.id) throw new Error('路线已修改或归档，请从项目重新打开。');
  const target = { projectId: saved.projectId, seriesId: null };
  const project = destination(workspace.head, target);
  const confirmed = stepMaterials(session, stepId);
  const selected = new Set(materialIds);
  if (!selected.size || selected.size > 100 || selected.size !== materialIds.length) throw new Error('请选择 1–100 个已确认的投料对象。');
  const choices = confirmed.reactants.filter(choice => choice.material && selected.has(choice.id));
  if (choices.length !== selected.size) throw new Error('所选投料的组成、质量或形态尚未确认。');
  const rows: ReagentRow[] = [];
  const routeSnapshot: RouteExperimentSnapshot = {
    version: 1, routeId: route.id, stepId, name: saved.name, revision: saved.revision,
    file: session.file.name, engine: session.document.engine.name + ' ' + session.document.engine.version,
    target: structuredClone(confirmed.target), reactants: [],
  };
  for (const choice of choices) {
    const material = structuredClone(choice.material!);
    const source = '路线 ' + saved.name + ' · 步骤 ' + stepId + ' · 对象 ' + choice.id
      + (choice.from ? ' · 复用步骤 ' + choice.from + ' 产物' : '');
    const row: ReagentRow = { ...blankReactionRow(), name: material.name, mw: material.mw, eq: null,
      ...(material.formula ? { formulaSnapshot: { formula: material.formula, source } } : {}) };
    rows.push(row);
    routeSnapshot.reactants.push({ rowId: row.id, material, intermediateFrom: choice.from });
  }
  const record = reactionRecord({
    schemaVersion: rows.some(row => row.formulaSnapshot) ? 4 : 1,
    reactionId: requestId, reactionName: allocateName(workspace.head, project, now), baselineReagentId: null,
    reagents: rows, updatedAt: now.toISOString(), revision: 1,
  }, target, now.toISOString());
  record.route = { routeId: saved.id, stepId };
  record.experiment = { routeSnapshot, product: confirmed.target.name,
    ...(confirmed.target.formula ? { formula: confirmed.target.formula } : {}), productMw: String(confirmed.target.mw) };
  workspace.records.push(record);
  workspace.head.activeId = record.id;
  return record;
}
