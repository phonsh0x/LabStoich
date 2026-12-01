import type { Recipe } from './recipes';
import type { ReactionDraft } from '../storage/reaction-draft';
import type { Experiment } from './experiment';
import { exact } from './reaction-plan';
import type { RouteReference, StructureRoute } from './structure-route';

export const DEFAULT_PROJECT = 'default-project';
export const projectShort = /^[A-Za-z0-9][A-Za-z0-9_-]{0,15}$/;
export interface Project {
  id: string;
  name: string;
  short: string;
  description: string;
  notes: string;
  color: string;
  archived: boolean;
}
export interface ReactionSeries { id: string; projectId: string; name: string; description: string }
export interface ReactionNamingCounter { projectId: string; day: string; last: number }
export interface ReactionRecord {
  id: string;
  projectId: string;
  seriesId: string | null;
  createdAt: string;
  modifiedAt?: string;
  accessedAt: string;
  source: { kind: 'reaction' | 'template'; id: string } | null;
  favorite: boolean;
  archived: boolean;
  experiment: Experiment;
  route?: RouteReference;
  draft: ReactionDraft;
}
export interface ReactionTemplate {
  id: string;
  name: string;
  description: string;
  category: string;
  tags: string;
  favorite: boolean;
  archived: boolean;
  sourceId: string | null;
  draft: ReactionDraft;
  experiment: Experiment;
}
export interface WorkspaceHead {
  version: 1;
  revision: number;
  activeId: string;
  projects: Project[];
  series: ReactionSeries[];
  counters: ReactionNamingCounter[];
  templates: ReactionTemplate[];
  recipes?: Recipe[];
  routes?: StructureRoute[];
  panel: { hidden: boolean; width: number; collapsed: string[]; compactOpen?: boolean };
}
export interface WorkspaceSnapshot { head: WorkspaceHead; records: ReactionRecord[] }
export interface Destination { projectId: string; seriesId: string | null }

export function checkProject(project: Project): void {
  if (!project.name.trim() || project.name.length > 160 || !projectShort.test(project.short)
    || project.description.length > 8192 || project.notes.length > 8192 || !/^#[0-9a-f]{6}$/i.test(project.color)) {
    throw new Error('请填写项目名称。简称用 1–16 个字母、数字、下划线或连字符，并以字母或数字开头。');
  }
}

export function initialWorkspace(draft: ReactionDraft, now: string): WorkspaceSnapshot {
  return {
    head: { version: 1, revision: 1, activeId: draft.reactionId,
      projects: [{ id: DEFAULT_PROJECT, name: '默认项目', short: 'RXN', description: '', notes: '', color: '#5169a0', archived: false }],
      series: [], counters: [], templates: [], panel: { hidden: false, width: 230, collapsed: [] } },
    records: [reactionRecord(draft, { projectId: DEFAULT_PROJECT, seriesId: null }, now)],
  };
}

export function reactionRecord(draft: ReactionDraft, target: Destination, now: string): ReactionRecord {
  return { id: draft.reactionId, ...target, createdAt: now, accessedAt: now, source: null, favorite: false, archived: false, experiment: {}, draft };
}

export function lastModified(record: ReactionRecord): string {
  return record.modifiedAt && Date.parse(record.modifiedAt) > Date.parse(record.draft.updatedAt) ? record.modifiedAt : record.draft.updatedAt;
}

export function destination(head: WorkspaceHead, target: Destination): Project {
  const project = head.projects.find(item => item.id === target.projectId);
  if (!project || project.archived) throw new Error('请先选择未归档的项目');
  if (target.seriesId !== null && !head.series.some(series => series.id === target.seriesId && series.projectId === target.projectId)) {
    throw new Error('该系列不属于选中的项目');
  }
  return project;
}

export function allocateName(head: WorkspaceHead, project: Project, date: Date): string {
  const day = String(date.getFullYear()) + String(date.getMonth() + 1).padStart(2, '0') + String(date.getDate()).padStart(2, '0');
  let counter = head.counters.find(row => row.projectId === project.id && row.day === day);
  if (!counter) { counter = { projectId: project.id, day, last: 0 }; head.counters.push(counter); }
  if (counter.last === Number.MAX_SAFE_INTEGER) throw new Error('当日反应编号已经达到上限');
  return project.short + '-' + day + '-' + String(++counter.last).padStart(3, '0');
}

export function preserveCounters(target: WorkspaceHead, previous: WorkspaceHead): void {
  const projects = new Set(target.projects.map(project => project.id));
  const counters = new Map(target.counters.map(counter => [counter.projectId + ':' + counter.day, counter]));
  for (const counter of previous.counters) {
    if (!projects.has(counter.projectId)) continue;
    const key = counter.projectId + ':' + counter.day;
    const known = counters.get(key);
    if (known) known.last = Math.max(known.last, counter.last);
    else { const copy = { ...counter }; counters.set(key, copy); target.counters.push(copy); }
  }
}

export function removeProject(workspace: WorkspaceSnapshot, projectId: string): void {
  if (projectId === DEFAULT_PROJECT) throw new Error('系统默认项目不能删除');
  for (const record of workspace.records.filter(row => row.projectId === projectId)) {
    record.projectId = DEFAULT_PROJECT;
    record.seriesId = null;
  }
  for (const route of workspace.head.routes ?? []) if (route.projectId === projectId) route.projectId = DEFAULT_PROJECT;
  workspace.head.projects = workspace.head.projects.filter(item => item.id !== projectId);
  for (const series of workspace.head.series.filter(item => item.projectId === projectId)) removeSeries(workspace, series.id);
  workspace.head.panel.collapsed = workspace.head.panel.collapsed.filter(id => id !== projectId);
  workspace.head.counters = workspace.head.counters.filter(item => item.projectId !== projectId);
}

export function removeSeries(workspace: WorkspaceSnapshot, seriesId: string): void {
  for (const record of workspace.records) if (record.seriesId === seriesId) record.seriesId = null;
  workspace.head.series = workspace.head.series.filter(item => item.id !== seriesId);
  workspace.head.panel.collapsed = workspace.head.panel.collapsed.filter(id => id !== 'series:' + seriesId);
}

export const validSource = (value: unknown) => value === null || exact(value, ['kind', 'id'])
  && (value.kind === 'reaction' || value.kind === 'template') && typeof value.id === 'string' && value.id.length > 0;
