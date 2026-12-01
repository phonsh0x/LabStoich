import { DEFAULT_PROJECT, checkProject, validSource, type Project, type ReactionRecord,
  type WorkspaceHead, type WorkspaceSnapshot } from '../history/workspace';
import { reusableExperiment, validExperiment } from '../history/experiment';
import { exact, object } from '../history/reaction-plan';
import { validRouteReference, validRouteSummary, type StructureRoute } from '../history/structure-route';
import { validRecipe } from '../history/recipes';
import { parseReactionDraft, type ReactionDraft } from './reaction-draft';

const id = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 512;
const text = (value: unknown, size = 8192) => typeof value === 'string' && value.length <= size;
const time = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const flag = (value: unknown) => typeof value === 'boolean';
const integer = (value: unknown, floor: number) => typeof value === 'number' && Number.isSafeInteger(value) && value >= floor;
const good = (condition: unknown): asserts condition => {
  if (!condition) throw new Error('项目或反应工作区数据损坏，已保留原数据');
};
const claim = (set: Set<string>, value: string) => {
  if (set.has(value)) throw new Error('工作区出现重复的身份或计数器');
  set.add(value);
};

function workspaceDraft(value: unknown): ReactionDraft {
  const draft = parseReactionDraft(value);
  const keys = ['schemaVersion', 'reactionId', 'reactionName', 'reagents', 'baselineReagentId', 'updatedAt', 'revision'];
  if (!id(draft.reactionId) || !exact(draft, draft.plan ? [...keys, 'plan'] : keys)) {
    throw new Error('反应记录包含未知字段或无效身份');
  }
  return draft;
}

export function parseWorkspace(value: unknown): WorkspaceSnapshot {
  const require: (value: unknown) => asserts value = good;
  require(exact(value, ['head', 'records']));
  const h = value.head;
  const headKeys = ['version', 'revision', 'activeId', 'projects', 'series', 'counters', 'templates', 'panel'];
  require(object(h) && exact(h, [...headKeys, ...['recipes', 'routes'].filter(key => Object.hasOwn(h, key))]));
  if (Object.hasOwn(h, 'recipes')) {
    const recipes = h.recipes;
    require(Array.isArray(recipes) && recipes.length <= 2000 && recipes.every(validRecipe)
      && new Set(recipes.map(recipe => recipe.id)).size === recipes.length);
  }
  require(h.version === 1 && id(h.activeId) && integer(h.revision, 1) && Array.isArray(h.projects)
    && Array.isArray(h.series) && Array.isArray(h.counters) && Array.isArray(h.templates)
    && Array.isArray(value.records));
  const ids = new Set<string>();
  let defaultExists = false;
  for (const project of h.projects) {
    require(exact(project, ['id', 'name', 'short', 'description', 'notes', 'color', 'archived']) && id(project.id)
      && typeof project.name === 'string' && typeof project.short === 'string' && typeof project.description === 'string'
      && typeof project.notes === 'string' && typeof project.color === 'string' && flag(project.archived));
    checkProject(project as unknown as Project);
    claim(ids, project.id);
    if (project.id === DEFAULT_PROJECT) { require(!project.archived); defaultExists = true; }
  }
  require(defaultExists);
  const routes = new Map<string, StructureRoute>();
  if (Object.hasOwn(h, 'routes')) {
    require(Array.isArray(h.routes) && h.routes.length > 0);
    for (const route of h.routes) {
      require(validRouteSummary(route) && ids.has(route.projectId) && !routes.has(route.id));
      routes.set(route.id, route);
    }
  }
  const seriesById = new Map<string, string>();
  for (const series of h.series) {
    require(exact(series, ['id', 'projectId', 'name', 'description']) && id(series.id) && id(series.projectId)
      && ids.has(series.projectId) && id(series.name) && text(series.name, 160) && text(series.description));
    require(!seriesById.has(series.id));
    seriesById.set(series.id, series.projectId);
  }
  const counters = new Set<string>();
  for (const counter of h.counters) {
    require(exact(counter, ['projectId', 'day', 'last']) && id(counter.projectId) && ids.has(counter.projectId)
      && typeof counter.day === 'string' && /^\d{8}$/.test(counter.day) && integer(counter.last, 1));
    claim(counters, counter.projectId + ':' + counter.day);
  }
  const templates = new Set<string>();
  for (const t of h.templates) {
    require(exact(t, ['id', 'name', 'description', 'category', 'tags', 'favorite', 'archived', 'sourceId', 'draft', 'experiment'])
      && id(t.id) && id(t.name) && text(t.name, 160) && text(t.description) && text(t.category, 160) && text(t.tags, 1024)
      && flag(t.favorite) && flag(t.archived) && (t.sourceId === null || id(t.sourceId)) && validExperiment(t.experiment));
    claim(templates, t.id);
    const draft = workspaceDraft(t.draft);
    require(Object.keys(reusableExperiment(t.experiment)).length === Object.keys(t.experiment).length
      && !t.experiment.yieldSetup?.reactants.some(item => item.effectiveMmol !== null || item.dose !== null)
      && draft.reagents.every(row => row.actualMassMg === null && row.actualVolumeUL === null
        && row.inventoryItemId === null && row.densitySelection.kind === 'manual' && !row.bottle
        && !Object.hasOwn(row.rawInputs, 'actualMassMg') && !Object.hasOwn(row.rawInputs, 'actualVolumeUL')));
  }
  const panel = h.panel;
  require((exact(panel, ['hidden', 'width', 'collapsed']) || exact(panel, ['hidden', 'width', 'collapsed', 'compactOpen']) && flag(panel.compactOpen))
    && flag(panel.hidden) && integer(panel.width, 176)
    && (panel.width as number) <= 380 && Array.isArray(panel.collapsed) && panel.collapsed.every(id)
    && new Set(panel.collapsed).size === panel.collapsed.length);
  const records = new Set<string>();
  for (const row of value.records) {
    const fields = ['id', 'projectId', 'seriesId', 'createdAt', 'accessedAt', 'source', 'favorite', 'archived', 'experiment', 'draft'];
    require(object(row) && exact(row, [...fields, ...['modifiedAt', 'route'].filter(key => Object.hasOwn(row, key))])
      && (!Object.hasOwn(row, 'modifiedAt') || time(row.modifiedAt))
      && id(row.id) && id(row.projectId) && ids.has(row.projectId)
      && (row.seriesId === null || (id(row.seriesId) && seriesById.get(row.seriesId) === row.projectId))
      && time(row.createdAt) && time(row.accessedAt) && validSource(row.source)
      && flag(row.favorite) && flag(row.archived) && validExperiment(row.experiment));
    if (Object.hasOwn(row, 'route')) {
      require(validRouteReference(row.route) && routes.get(row.route.routeId)?.stepIds.includes(row.route.stepId)
        && row.experiment.routeSnapshot?.routeId === row.route.routeId && row.experiment.routeSnapshot.stepId === row.route.stepId
        && row.experiment.routeSnapshot.revision <= routes.get(row.route.routeId)!.revision);
    }
    claim(records, row.id);
    require(workspaceDraft(row.draft).reactionId === row.id);
  }
  require(records.has(h.activeId));
  return { head: h as unknown as WorkspaceHead, records: value.records as ReactionRecord[] };
}
