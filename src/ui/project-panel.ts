import { recipeMethods, scaleRecipe } from '../history/recipes';
import { recordedYield, yieldResultText } from '../history/yield-record';
import { ratio } from '../calculator/quantities';
import type { YieldSetup } from '../history/yield-record';
import { allocateName, checkProject, DEFAULT_PROJECT, destination, lastModified, reactionRecord, removeProject, removeSeries,
  type Destination, type Project, type ReactionRecord, type ReactionSeries, type ReactionTemplate, type WorkspaceSnapshot } from '../history/workspace';
import { experimentFields, experimentLabels, numericExperimentFields, reactionStatuses, reusableExperiment, reusableFields, validExperiment,
  type Experiment, type ExperimentField } from '../history/experiment';
import { aliasesByIdentity, defaultReactionSearch, findReactions, type ReactionSearch } from '../history/workspace-search';
import type { Compound } from '../chemistry/types';
import type { PlannedAmount, ReactionPlan } from '../history/reaction-plan';
import type { ReactionDraft } from '../storage/reaction-draft';
import type { StructureRoute } from '../history/structure-route';
import type { StructureConfirmationSnapshot } from '../structure-import/session';
import { encodeRouteEvidence, type RouteSave } from '../storage/route-evidence';
import { calculateWorkbench } from './calculation';
import { blankReactionRow, setReactionPlan, state } from './model';
import { copyPlanDraft } from './reaction-copy';
import { button, formDialog, node, value, type Field } from './project-dialog';

const MIN_SIDEBAR_WIDTH = 220;
const MAX_SIDEBAR_WIDTH = 380;
const DEFAULT_SIDEBAR_WIDTH = 248;

function clampWidth(width: number): number {
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

function svgIcon(id: string, className = 'icon'): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', className);
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#' + id);
  svg.append(use);
  return svg;
}

function appendRouteExperimentSummary(host: HTMLElement, origin: NonNullable<Experiment['routeSnapshot']>) {
  const section = node('fieldset'), details = node('details');
  section.append(node('legend', '路线材料快照'));
  details.append(node('summary', origin.file + ' · ' + origin.engine));
  const materials = [origin.target, ...origin.reactants.map(entry => entry.material)];
  for (const [index, material] of materials.entries()) {
    const form = Object.values(material.form).filter(Boolean).join(' · ') || '图示形态';
    const status = { 'user-reviewed': '图示身份已复核', candidate: '身份候选', withheld: '身份待核对' }[material.identityStatus];
    details.append(node('p', [index ? '原料' : '目标产物', material.name, material.formula ?? '仅有质量依据',
      material.mw + ' g/mol', form, status, material.sourceText].filter(Boolean).join(' · ')));
  }
  section.append(details); host.append(section);
}

type Change = (snapshot: WorkspaceSnapshot) => void;
export interface ProjectPanelActions {
  blocked(): boolean;
  change(update: Change): Promise<void>;
  savedSnapshot(): Promise<WorkspaceSnapshot>;
  compounds(): Promise<readonly Compound[]>;
  routeWriteBlock(): string | null;
  loadRoute(id: string): Promise<{ summary: StructureRoute; snapshot: StructureConfirmationSnapshot }>;
  changeRoutes(update: Change, save?: RouteSave): Promise<void>;
}

function addReaction(snapshot: WorkspaceSnapshot, target: Destination, reusable?: ReactionDraft,
  source: ReactionRecord['source'] = null, experiment: Experiment = {}) {
  const project = destination(snapshot.head, target), now = new Date();
  const row = reusable ? undefined : blankReactionRow();
  const draft: ReactionDraft = {
    ...reusable, schemaVersion: reusable?.schemaVersion ?? 1, reactionId: crypto.randomUUID(),
    reactionName: allocateName(snapshot.head, project, now), reagents: reusable?.reagents ?? [row!],
    baselineReagentId: reusable ? reusable.baselineReagentId : row!.id, updatedAt: now.toISOString(), revision: 1,
  };
  const record = reactionRecord(draft, target, now.toISOString());
  record.source = source;
  record.experiment = reusableExperiment(experiment);
  snapshot.records.push(record);
  snapshot.head.activeId = record.id;
  return record;
}

function readAmount(form: FormData, field: string, unit: string): PlannedAmount | null {
  const raw = value(form, field).trim();
  if (!raw) return null;
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0 || !['mmol', 'mg', 'uL'].includes(unit)) throw new Error('请填写大于零的有限计划用量');
  return { value: amount, unit: unit as PlannedAmount['unit'] };
}

const scaleChoices: [string, string][] = [['mmol', 'mmol'], ['mg', 'mg'], ['uL', 'µL']];
const scales = (plan?: ReactionPlan): [Field, Field] => [
  { key: 'scale', label: '基准计划用量（留空沿用原计划）', value: String(plan?.baseline?.value ?? ''), kind: 'number' },
  { key: 'unit', label: '计划单位', value: plan?.baseline?.unit ?? 'mmol', choices: scaleChoices },
];

function withScale(draft: ReactionDraft, scale: PlannedAmount | null): ReactionDraft {
  if (!scale) return draft;
  if (!draft.baselineReagentId) throw new Error('请先为来源选定基准行');
  return { ...draft, schemaVersion: draft.schemaVersion === 4 ? 4 : 3, plan: { ...draft.plan, baseline: scale, fixed: draft.plan?.fixed ?? [] } };
}

const productInputLabels: Partial<Record<ExperimentField, string>> = {
  productMass: '实际收得质量（mg）',
  productAmount: '手动记录的实际产物量（mmol）',
  theoreticalYield: '手动记录的理论产物量（mmol）',
  automaticProductMmol: '自动产率用产物量（mmol，代替收得质量）',
  yieldBasis: '手动产率的参考底物及计量关系',
};

function fieldsForExperiment(experiment: Experiment, keys: readonly ExperimentField[]): Field[] {
  return keys.map(key => ({
    key, label: productInputLabels[key] ?? experimentLabels[key], value: experiment[key] ?? '',
    kind: key === 'date' ? 'date' : numericExperimentFields.has(key) ? 'number'
      : ['number', 'product', 'formula'].includes(key) ? 'text' : 'textarea',
    group: key.startsWith('planned') ? '计划条件' : key.startsWith('actual') ? '实际条件'
      : ['product', 'formula', 'productMw', 'productMass', 'productMassPurity', 'automaticProductMmol', 'productAmount', 'theoreticalYield', 'yield', 'yieldBasis', 'appearance'].includes(key) ? '产物与产率'
      : ['number', 'date', 'purpose'].includes(key) ? '实验信息' : '实验过程',
  }));
}

function readExperiment(form: FormData, keys: readonly ExperimentField[]): Experiment {
  const experiment: Experiment = {};
  for (const key of keys) {
    const content = value(form, key).trim();
    if (content) experiment[key] = content;
  }
  const status = reactionStatuses.find(item => item === value(form, 'status'));
  if (status) experiment.status = status;
  if (!validExperiment(experiment)) throw new Error('实验日期或数值无效。手动填写产率时需注明参考底物及化学计量依据。');
  return experiment;
}

type SidebarTab = 'projects' | 'recent' | 'favorites' | 'templates';
type MenuEntry =
  | { readonly separator: true }
  | { readonly label: string; readonly disabled?: boolean; readonly danger?: boolean; readonly action: () => void };

export function mountProjectPanel(actions: ProjectPanelActions) {
  const panel = document.querySelector<HTMLElement>('#project-panel')!;
  const toggle = document.querySelector<HTMLButtonElement>('#toggle-project-panel')!;
  const workspace = document.querySelector<HTMLElement>('#workspace')!;
  const compact = window.matchMedia('(max-width: 1439px)');

  let snapshot: WorkspaceSnapshot | null = null;
  let working = false;
  let notice = '';
  const selected = new Set<string>();
  let showArchived = false;
  let tab: SidebarTab = 'projects';
  let filtersOpen = false;
  let search: ReactionSearch = { ...defaultReactionSearch };
  let templateQuery = '';
  let builtIn: readonly Compound[] | undefined;
  let aliases: ReadonlyMap<string, readonly string[]> = new Map();
  let aliasesLoaded = false;
  let aliasesLoading = false;
  let dragged: string | null = null;
  let compactOverride: boolean | undefined;
  let localWidthOverride: number | undefined;
  const localCollapsed = new Set<string>();

  /* ------------------------------------------------------------------------
     视口级 Liquid Glass 上下文菜单管理（绝不被侧栏滚动裁切）
     ------------------------------------------------------------------------ */
  let activeMenu: { el: HTMLElement; hostRow: HTMLElement; anchor: HTMLElement } | null = null;

  function closeContextMenu(restoreFocus = false): void {
    if (!activeMenu) return;
    const { el, hostRow, anchor } = activeMenu;
    activeMenu = null;
    hostRow.classList.remove('menu-open');
    anchor.setAttribute('aria-expanded', 'false');
    el.remove();
    if (restoreFocus && anchor.isConnected) anchor.focus();
  }

  function openContextMenu(anchor: HTMLElement, hostRow: HTMLElement, entries: readonly MenuEntry[]): void {
    if (activeMenu?.anchor === anchor) {
      closeContextMenu(false);
      return;
    }
    closeContextMenu(false);
    const menu = node('div');
    menu.className = 'ps-context-menu';
    menu.setAttribute('role', 'menu');
    for (const entry of entries) {
      if ('separator' in entry) {
        const sep = node('div');
        sep.className = 'ps-menu-sep';
        sep.setAttribute('role', 'separator');
        menu.append(sep);
        continue;
      }
      const item = node('button', entry.label);
      item.type = 'button';
      item.className = 'ps-menu-item' + (entry.danger ? ' ps-menu-item--danger' : '');
      item.setAttribute('role', 'menuitem');
      item.disabled = Boolean(entry.disabled);
      item.onclick = (event) => {
        event.stopPropagation();
        closeContextMenu(false);
        entry.action();
      };
      menu.append(item);
    }
    document.body.append(menu);
    const rect = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth || 180;
    const mh = menu.offsetHeight || 200;
    const left = Math.max(8, Math.min(rect.right - mw, window.innerWidth - mw - 8));
    const preferTop = rect.bottom + 4;
    const top = preferTop + mh <= window.innerHeight - 8
      ? preferTop
      : Math.max(8, rect.top - mh - 4);
    menu.style.left = `${Math.round(left)}px`;
    menu.style.top = `${Math.round(top)}px`;
    hostRow.classList.add('menu-open');
    anchor.setAttribute('aria-expanded', 'true');
    activeMenu = { el: menu, hostRow, anchor };
  }

  document.addEventListener('pointerdown', (event) => {
    if (!activeMenu) return;
    const target = event.target as Node | null;
    if (target && (activeMenu.el.contains(target) || activeMenu.anchor.contains(target))) return;
    closeContextMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && activeMenu) {
      event.stopPropagation();
      closeContextMenu(true);
    }
  });
  window.addEventListener('resize', () => closeContextMenu(false));

  /* ------------------------------------------------------------------------
     核心执行与跨模块工具入口绑定（保持顶栏工具箱 100% 畅通）
     ------------------------------------------------------------------------ */
  const run = (action: () => Promise<void> | void) => {
    if (working) return;
    working = true;
    void Promise.resolve().then(action)
      .then(() => { notice = ''; })
      .catch(error => { notice = String(error instanceof Error ? error.message : error); })
      .finally(() => { working = false; render(); });
  };
  const mutate = (change: Change) => actions.change(change);

  async function ensureAliases(): Promise<void> {
    if (aliasesLoaded || aliasesLoading) return;
    aliasesLoading = true;
    try {
      if (!builtIn) {
        const library = await import('../catalog/library');
        builtIn = library.loadCatalog().entries.map(entry => entry.compound);
      }
      aliases = aliasesByIdentity([...builtIn, ...await actions.compounds()]);
      aliasesLoaded = true;
      if (isSearchActive()) renderBody();
    } catch {
      /* 别名载入失败时不阻断基础名称搜索。 */
    } finally {
      aliasesLoading = false;
    }
  }

  async function toolCompounds() {
    const { loadCatalog } = await import('../catalog/library');
    builtIn ??= loadCatalog().entries.map(entry => entry.compound);
    return [...builtIn, ...await actions.compounds()];
  }

  async function applyToolExperiment(details: Experiment, createNew: boolean): Promise<boolean> {
    if (actions.blocked()) throw new Error('当前页面无法安全写入反应记录');
    const saved = await actions.savedSnapshot();
    const candidates = saved.records.filter(row => !row.archived);
    if (!createNew && !candidates.length) throw new Error('没有可关联的未归档反应');
    const choices: [string, string][] = candidates.map(row => [row.id, row.draft.reactionName]);
    const form = await formDialog(createNew ? '选择新反应归属' : '选择目标反应',
      [createNew ? targetField() : { key: 'id', label: '目标反应', choices, value: saved.head.activeId }], '查看拟填内容');
    if (!form) return false;
    const record = candidates.find(row => row.id === value(form, 'id'));
    if (!createNew && !record) throw new Error('目标反应不存在');
    const patch = structuredClone(details);
    const before = record?.experiment ?? {};
    const next = { ...before, ...patch };
    if (patch.productMass !== undefined) delete next.automaticProductMmol;
    if (patch.automaticProductMmol !== undefined) delete next.productMass;
    if (patch.yieldSetup) for (const key of ['product', 'formula', 'productMw', 'productMass', 'automaticProductMmol', 'productMassPurity'] as const) {
      if (patch[key] === undefined) delete next[key];
    }
    const changes = experimentFields.filter(key => before[key] !== next[key]).map(key =>
      experimentLabels[key] + '：' + (before[key] ?? '空白') + ' → ' + (next[key] ?? '空白'));
    if (patch.yieldSetup) {
      changes.push('自动产率依据：' + (before.yieldSetup ? '已有依据' : '空白') + ' → ' + patch.yieldSetup.productSource,
        ...patch.yieldSetup.reactants.map(r => (r.name || r.rowId) + ' · ' + r.calculationBasis + ' · 系数 ' + r.coefficient),
        yieldResultText(recordedYield(next), patch.yieldSetup.basis));
    }
    if (!validExperiment(next)) throw new Error('拟填实验详情无效，请检查字段与长度');
    if (!await formDialog('确认应用计算结果', [], '确认写入', [record?.draft.reactionName ?? '新建反应', ...changes].join('\n'))) return false;
    const newRows = createNew && next.yieldSetup ? next.yieldSetup.reactants.map(entry => {
      const row = blankReactionRow();
      row.name = entry.name;
      row.mw = entry.mw;
      const dose = entry.dose;
      if (dose?.unit === 'mg' || dose?.unit === 'g') {
        row.actualMassMg = dose.unit === 'g' ? ratio([dose.value, 1000]) : dose.value;
        if (dose.massPurityPercent !== null) { row.purity = dose.massPurityPercent; row.purityKind = 'mass-percent'; }
      }
      if (entry.formula) row.formulaSnapshot = { formula: entry.formula, source: entry.identity || '独立产率计算器' };
      entry.rowId = row.id;
      return row;
    }) : undefined;
    await mutate(data => {
      const now = new Date().toISOString();
      const draft: ReactionDraft | undefined = newRows ? { schemaVersion: newRows.some(row => row.formulaSnapshot) ? 4 : 1,
        reactionId: 'pending', reactionName: '', revision: 1, updatedAt: now, baselineReagentId: newRows[0]!.id, reagents: newRows } : undefined;
      const item = createNew ? addReaction(data, targetFor(form), draft) : data.records.find(row => row.id === record?.id);
      if (!item || item.archived || !createNew && JSON.stringify(item.experiment) !== JSON.stringify(before)) throw new Error('反应已变更，请重新确认');
      item.experiment = next;
      item.modifiedAt = new Date().toISOString();
    });
    return true;
  }

  async function applyToolNotes(text: string) {
    const saved = await actions.savedSnapshot();
    const item = saved.records.find(row => row.id === saved.head.activeId);
    if (!item || item.archived || actions.blocked()) throw new Error('当前反应不可写入实验备注');
    const notes = [item.experiment.notes, text].filter(Boolean).join('\n');
    if (notes.length > 8192) throw new Error('实验备注超出长度限制');
    if (!await formDialog('确认追加质谱结果', [], '确认追加',
      item.draft.reactionName + '\n原值：' + (item.experiment.notes ?? '空白') + '\n新值：' + notes)) return;
    await mutate(data => {
      const current = data.records.find(row => row.id === item.id);
      if (!current || current.archived || current.experiment.notes !== item.experiment.notes) throw new Error('备注已变更，请重新确认');
      current.experiment.notes = notes;
      current.modifiedAt = new Date().toISOString();
    });
  }

  // 顶栏「工具箱」入口绑定（必须保留，避免跨模块断链）
  const toolsButton = document.getElementById('btn-chem-tools');
  if (toolsButton) {
    toolsButton.onclick = () => run(async () => {
      const { openChemTools } = await import('./chem-tools');
      openChemTools({
        load: toolCompounds,
        workspace: () => snapshot,
        blocked: actions.blocked,
        apply: applyToolExperiment,
        notes: applyToolNotes,
        recipe: async exit => {
          const { openRecipeBook } = await import('./recipe-book');
          openRecipeBook({ blocked: actions.blocked, current: () => snapshot, mutate }, exit);
        },
      });
    });
  }
  const structureButton = document.getElementById('btn-structure-import');
  if (structureButton) {
    structureButton.onclick = () => run(() => openStructure());
  }

  async function openStructure(projectId?: string, routeId?: string) {
    const [{ openStructureImport }, stored] = await Promise.all([
      import('./structure-import/index'), routeId ? actions.loadRoute(routeId) : Promise.resolve(undefined),
    ]);
    openStructureImport(async () => {
      const [{ loadCatalog }, { isCustomCompound }] = await Promise.all([import('../catalog/library'), import('../catalog/custom')]);
      const catalog = loadCatalog().entries;
      const local = (await actions.compounds()).filter(isCustomCompound);
      return [
        ...catalog.map(entry => ({ origin: 'builtin-catalog' as const, compound: entry.compound,
          ...(entry.record?.form.solvate ? { solvate: entry.record.form.solvate } : {}) })),
        ...local.map(compound => ({ origin: 'custom-catalog' as const, compound })),
      ];
    }, {
      ...(projectId ? { projectId } : {}), ...(stored ? { stored } : {}),
      editor: {
        projects: () => snapshot?.head.projects ?? [],
        blocked: actions.routeWriteBlock,
        save: async (confirmation, projectId, name, previous) => {
          const summary: StructureRoute = { id: confirmation.sessionId, projectId, name, archived: false,
            revision: (previous?.revision ?? 0) + 1, stepIds: confirmation.steps.map(step => step.id) };
          await actions.changeRoutes(() => {}, { summary, expected: previous?.revision ?? null,
            evidence: encodeRouteEvidence(summary.id, confirmation) });
          return summary;
        },
        create: async (route, stepId, ids, requestId) => {
          const [{ StructureImportSession }, { createRouteExperiment }, stored] = await Promise.all([
            import('../structure-import/session'), import('../structure-import/route-experiment'), actions.loadRoute(route.id),
          ]);
          if (stored.summary.revision !== route.revision) throw new Error('路线已变更，请重新打开后新建实验。');
          const session = StructureImportSession.resume(stored.snapshot);
          await actions.changeRoutes(data => { createRouteExperiment(data, route, session, stepId, ids, requestId); closeCompact(data); });
        },
        experiments: (routeId, stepId) => snapshot?.records.filter(record => record.route?.routeId === routeId
          && record.route.stepId === stepId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)) ?? [],
        openExperiment: record => run(() => experiment(record)),
      },
    });
  }

  /* ------------------------------------------------------------------------
     业务操作弹窗（新建/编辑/移动/复制/实验详情/模板/Excel/计划规模）
     ------------------------------------------------------------------------ */
  const active = () => snapshot?.records.find(row => row.id === snapshot?.head.activeId);
  const localCompact = () => compactOverride ?? snapshot?.head.panel.compactOpen ?? false;
  const closeCompact = (data: WorkspaceSnapshot) => { if (compact.matches) data.head.panel.compactOpen = false; };

  function hasActiveFilters(): boolean {
    return Boolean(
      search.project
      || search.series
      || search.status
      || search.from
      || search.to
      || search.favorites
      || search.archived !== 'exclude'
      || search.dateField !== 'modified'
      || search.sort !== 'modified',
    );
  }

  function isSearchActive(): boolean {
    return tab !== 'templates' && (search.query.trim().length > 0 || hasActiveFilters());
  }

  async function editProject(existing?: Project) {
    const form = await formDialog(existing ? '编辑项目' : '新建项目', [
      { key: 'name', label: '项目名称', value: existing?.name ?? '' },
      { key: 'short', label: '简称（1–16 位字母、数字、下划线或连字符）', value: existing?.short ?? '' },
      { key: 'description', label: '描述', value: existing?.description ?? '', kind: 'textarea' },
      { key: 'notes', label: '备注', value: existing?.notes ?? '', kind: 'textarea' },
      { key: 'color', label: '识别色', value: existing?.color ?? '#007AFF', kind: 'color' },
    ]);
    if (!form) return;
    const project = { id: existing?.id ?? crypto.randomUUID(), name: value(form, 'name').trim(), short: value(form, 'short').trim(),
      description: value(form, 'description'), notes: value(form, 'notes'), color: value(form, 'color'), archived: existing?.archived ?? false };
    checkProject(project);
    await mutate(data => {
      const index = data.head.projects.findIndex(item => item.id === project.id);
      if (index < 0) data.head.projects.push(project);
      else data.head.projects[index] = project;
    });
  }

  const targetFor = (form: FormData): Destination => {
    const key = value(form, 'destination');
    const series = snapshot?.head.series.find(item => 'series:' + item.id === key);
    return series ? { projectId: series.projectId, seriesId: series.id } : { projectId: key.slice('project:'.length), seriesId: null };
  };

  function targetField(projectId = DEFAULT_PROJECT, seriesId: string | null = null): Field {
    const options: [string, string][] = [];
    for (const project of snapshot?.head.projects.filter(item => !item.archived) ?? []) {
      options.push(['project:' + project.id, project.name]);
      for (const series of snapshot?.head.series.filter(item => item.projectId === project.id) ?? []) {
        options.push(['series:' + series.id, project.name + ' / ' + series.name]);
      }
    }
    const desired = seriesId ? 'series:' + seriesId : 'project:' + projectId;
    return { key: 'destination', label: '目标项目或系列', value: options.some(([id]) => id === desired) ? desired : 'project:' + DEFAULT_PROJECT, choices: options };
  }

  async function move(ids: ReadonlySet<string>) {
    const form = await formDialog('移动 ' + ids.size + ' 条反应', [targetField()]);
    if (!form) return;
    await moveTo(ids, targetFor(form));
  }

  async function moveTo(ids: ReadonlySet<string>, target: Destination) {
    await mutate(data => {
      destination(data.head, target);
      for (const record of data.records) if (ids.has(record.id)) Object.assign(record, target);
    });
    selected.clear();
  }

  async function create(target: Destination) {
    await mutate(data => { addReaction(data, target); closeCompact(data); });
  }

  async function duplicate(record: ReactionRecord) {
    const form = await formDialog('复制为新反应 · 实际投料和原库存绑定将留空', [targetField(record.projectId, record.seriesId), ...scales()]);
    if (!form) return;
    const scale = readAmount(form, 'scale', value(form, 'unit'));
    const target = targetFor(form);
    await mutate(data => {
      const source = data.records.find(item => item.id === record.id);
      if (!source) throw new Error('原反应已不存在');
      addReaction(data, target, withScale(copyPlanDraft(source.draft), scale), { kind: 'reaction', id: source.id }, source.experiment);
      closeCompact(data);
    });
  }

  async function editSeries(project: Project, series?: ReactionSeries) {
    const form = await formDialog(series ? '编辑反应系列' : '新建反应系列', [
      { key: 'name', label: '系列名称', value: series?.name ?? '' },
      { key: 'description', label: '系列描述', kind: 'textarea', value: series?.description ?? '' },
    ]);
    if (!form) return;
    const name = value(form, 'name').trim(), description = value(form, 'description');
    if (!name || name.length > 160 || description.length > 8192) throw new Error('请填写 1–160 字的系列名称，描述最多 8192 字。');
    await mutate(data => {
      destination(data.head, { projectId: project.id, seriesId: null });
      if (!series) data.head.series.push({ id: crypto.randomUUID(), projectId: project.id, name, description });
      else Object.assign(data.head.series.find(item => item.id === series.id)!, { name, description });
    });
  }

  async function experiment(record: ReactionRecord) {
    const currentWorkspace = actions.blocked() ? snapshot! : await actions.savedSnapshot();
    record = currentWorkspace.records.find(row => row.id === record.id) ?? record;
    let setup: YieldSetup | undefined = record.experiment.yieldSetup;
    const read = (data: FormData) => {
      const details = readExperiment(data, experimentFields);
      if (setup && details.productMass !== undefined && details.automaticProductMmol !== undefined) {
        throw new Error('自动产率只能填写收得质量或替代产物量中的一项。');
      }
      return details;
    };
    const { mountReactionYield } = await import('./reaction-yield');
    const project = currentWorkspace.head.projects.find(item => item.id === record.projectId)!;
    const series = currentWorkspace.head.series.find(item => item.id === record.seriesId);
    const origin = record.experiment.routeSnapshot;
    const summary = [project.name, series?.name, origin ? '来源 ' + origin.name + ' · 步骤 ' + origin.stepId : '',
      '建立 ' + new Date(record.createdAt).toLocaleString(),
      '修改 ' + new Date(lastModified(record)).toLocaleString()].filter(Boolean).join(' · ');
    const form = await formDialog('实验详情 · ' + record.draft.reactionName, [
      { key: 'status', label: '实验状态', value: record.experiment.status ?? '草稿',
        choices: reactionStatuses.map(status => [status, status]), group: '实验信息' },
      ...fieldsForExperiment(record.experiment, experimentFields),
    ], '保存实验详情', summary, actions.blocked(), read,
    host => {
      mountReactionYield(host, record, read, () => setup, next => { setup = next; }, toolCompounds, actions.blocked());
      if (origin) appendRouteExperimentSummary(host, origin);
      if (record.experiment.recipeUses?.length) {
        const recipes = node('fieldset');
        recipes.append(node('legend', '关联配方快照'));
        for (const use of record.experiment.recipeUses) {
          const summaryEl = node('details');
          summaryEl.append(node('summary', use.recipe.name + ' · ' + use.target + ' ' + use.recipe.basis.unit),
            node('p', [use.recipe.source, use.recipe.notes].filter(Boolean).join(' · ')));
          const list = node('ul');
          try {
            for (const item of scaleRecipe(use.recipe, use.target)) list.append(node('li',
              [item.name, recipeMethods[item.method], item.scaled ?? item.amount, item.unit].join(' · ')));
          } catch (error) { list.append(node('li', error instanceof Error ? error.message : String(error))); }
          summaryEl.append(list);
          recipes.append(summaryEl);
        }
        host.append(recipes);
      }
    });
    if (!form) return;
    const details = read(form);
    if (setup) details.yieldSetup = setup;
    if (record.experiment.recipeUses) details.recipeUses = structuredClone(record.experiment.recipeUses);
    if (origin) details.routeSnapshot = origin;
    await mutate(data => {
      const item = data.records.find(candidate => candidate.id === record.id)!;
      item.experiment = details;
      item.modifiedAt = new Date().toISOString();
    });
  }

  async function editTemplate(template?: ReactionTemplate, source?: ReactionRecord) {
    const reuse = template?.experiment ?? source?.experiment ?? {};
    const form = await formDialog(template ? '编辑模板' : '新建模板', [
      { key: 'name', label: '模板名称', value: template?.name ?? source?.draft.reactionName ?? '' },
      { key: 'description', label: '模板描述', value: template?.description ?? '', kind: 'textarea' },
      { key: 'category', label: '分类', value: template?.category ?? '' },
      { key: 'tags', label: '标签（逗号分隔）', value: template?.tags ?? '' },
      ...(source ? [] : [{ key: 'base', label: '投料工作台', value: 'keep',
        choices: [['keep', template ? '保留现有投料' : '空白投料'], ['active', '采用当前反应的投料']] as [string, string][] }]),
      ...scales(template?.draft.plan),
      ...fieldsForExperiment(reuse, reusableFields),
    ], '保存模板', '模板保留计划数据。实际投料、实验结果和库存瓶绑定会留空。');
    if (!form) return;
    const name = value(form, 'name').trim(), description = value(form, 'description'), category = value(form, 'category').trim(), tags = value(form, 'tags').trim();
    if (!name || name.length > 160 || description.length > 8192 || category.length > 160 || tags.length > 1024) {
      throw new Error('请填写有效的模板名称、描述、分类和标签。名称和分类最多 160 字。');
    }
    const planValue = readAmount(form, 'scale', value(form, 'unit'));
    const recorded = readExperiment(form, reusableFields);
    await mutate(data => {
      const copying = value(form, 'base') === 'active';
      const from = data.records.find(item => item.id === (copying ? data.head.activeId : source?.id));
      const id = template?.id ?? crypto.randomUUID(), now = new Date().toISOString(), row = blankReactionRow();
      const material = from ? copyPlanDraft(from.draft) : template?.draft
        ?? { schemaVersion: 1 as const, reactionId: id, reactionName: name, revision: 1, updatedAt: now, baselineReagentId: row.id, reagents: [row] };
      const next: ReactionTemplate = { id, name, description, category, tags, favorite: template?.favorite ?? false, archived: template?.archived ?? false,
        sourceId: from?.id ?? template?.sourceId ?? null, draft: withScale({ ...material, reactionId: id, reactionName: name, updatedAt: now }, planValue),
        experiment: { ...reusableExperiment(from?.experiment ?? reuse), ...recorded } };
      const index = data.head.templates.findIndex(item => item.id === id);
      if (index < 0) data.head.templates.push(next);
      else data.head.templates[index] = next;
    });
    tab = 'templates';
  }

  async function fromTemplate(template: ReactionTemplate) {
    const form = await formDialog('从模板新建反应', [targetField(), ...scales()]);
    if (!form) return;
    const target = targetFor(form), scale = readAmount(form, 'scale', value(form, 'unit'));
    await mutate(data => {
      const source = data.head.templates.find(item => item.id === template.id);
      if (!source || source.archived) throw new Error('该模板已归档或删除');
      addReaction(data, target, withScale(structuredClone(source.draft), scale), { kind: 'template', id: source.id }, source.experiment);
      closeCompact(data);
    });
    tab = 'projects';
  }

  async function excel(selection: { projectId: string } | { reactionId: string }) {
    const form = await formDialog('导出 Excel', [
      { key: 'amount', label: '投料范围', value: 'both', choices: [['both', '计划与实际'], ['plan', '仅计划'], ['actual', '仅实际']] },
      { key: 'experiment', label: '实验详情', value: 'yes', choices: [['yes', '包含实验详情'], ['no', '仅投料及基本信息']] },
    ], '下载 .xlsx', 'Excel 用于查阅、打印或交流。完整还原工作区请使用 JSON 完整备份。');
    if (!form) return;
    const data = await actions.savedSnapshot();
    const { downloadWorkbook } = await import('../history/xlsx-export');
    const amount = value(form, 'amount');
    if (amount !== 'both' && amount !== 'plan' && amount !== 'actual') throw new Error('投料范围无效');
    downloadWorkbook(data, selection, { amount, details: value(form, 'experiment') === 'yes' });
  }

  async function plan() {
    const current = state.plan;
    const fields: Field[] = [
      { key: 'scale', label: '基准计划用量（留空则沿用实际基准推导）', value: String(current?.baseline?.value ?? ''), kind: 'number' },
      { key: 'unit', label: '基准计划单位', value: current?.baseline?.unit ?? 'mmol', choices: scaleChoices },
      { key: 'factor', label: '按现有基准放大或缩小倍数（与基准用量二选一）', kind: 'number' },
    ];
    const rows = state.rows.filter(row => row.id !== state.baseReagentId);
    for (const row of rows) {
      const fixed = current?.fixed.find(item => item.rowId === row.id)?.amount;
      fields.push({ key: 'fixed:' + row.id, label: (row.name || row.id) + ' 固定量（留空按当量）', value: String(fixed?.value ?? ''), kind: 'number' },
        { key: 'fixed-unit:' + row.id, label: '固定量单位', value: fixed?.unit ?? (row.mode === 'volume' ? 'uL' : 'mg'), choices: scaleChoices.slice(1) });
    }
    const form = await formDialog('计划规模与固定用量', fields, '保存计划');
    if (!form) return;
    let baseline = readAmount(form, 'scale', value(form, 'unit'));
    const factor = readAmount(form, 'factor', 'mmol');
    if (factor) {
      const reference = calculateWorkbench(state.rows, state.baseReagentId, undefined, current).get(state.baseReagentId ?? '')?.mmol;
      const scaled = (reference ?? 0) * factor.value;
      if (baseline || !Number.isFinite(scaled) || scaled <= 0) throw new Error('倍数缩放需要有效的现有基准，请将基准计划用量字段清空');
      baseline = { value: scaled, unit: 'mmol' };
    }
    if (baseline && !state.baseReagentId) throw new Error('请先选定基准行');
    const fixed: ReactionPlan['fixed'][number][] = [];
    for (const row of rows) {
      const amount = readAmount(form, 'fixed:' + row.id, value(form, 'fixed-unit:' + row.id));
      if (amount) fixed.push({ rowId: row.id, amount });
    }
    const concentration = state.plan?.concentration;
    setReactionPlan(baseline || fixed.length || concentration ? { baseline, fixed, ...(concentration ? { concentration } : {}) } : null);
  }

  /* ------------------------------------------------------------------------
     拖拽移动与折叠状态辅助
     ------------------------------------------------------------------------ */
  function attachDropTarget(element: HTMLElement, target: Destination): void {
    if (actions.blocked()) return;
    element.ondragover = event => {
      if (!dragged) return;
      event.preventDefault();
      element.classList.add('is-drop-target');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    };
    element.ondragleave = () => {
      element.classList.remove('is-drop-target');
    };
    element.ondrop = event => {
      element.classList.remove('is-drop-target');
      if (!dragged) return;
      event.preventDefault();
      const id = dragged;
      dragged = null;
      run(() => moveTo(new Set([id]), target));
    };
  }

  function isCollapsed(key: string): boolean {
    if (actions.blocked()) return localCollapsed.has(key);
    return snapshot!.head.panel.collapsed.includes(key);
  }

  function toggleCollapsed(key: string): void {
    if (actions.blocked()) {
      if (localCollapsed.has(key)) localCollapsed.delete(key);
      else localCollapsed.add(key);
      renderBody();
      return;
    }
    const currentlyCollapsed = snapshot!.head.panel.collapsed.includes(key);
    run(() => mutate(data => {
      data.head.panel.collapsed = currentlyCollapsed
        ? data.head.panel.collapsed.filter(id => id !== key)
        : [...data.head.panel.collapsed, key];
    }));
  }

  /* ------------------------------------------------------------------------
     视图区块构建：反应条目 / 路线子组 / 系列子组 / 项目树 / 模板列表
     ------------------------------------------------------------------------ */
  function makeIconButton(iconId: string, label: string, onClick: (event: MouseEvent) => void, disabled = false): HTMLButtonElement {
    const btn = node('button');
    btn.type = 'button';
    btn.className = 'ps-icon-btn';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.disabled = disabled;
    btn.append(svgIcon(iconId));
    btn.onclick = (event) => {
      event.stopPropagation();
      onClick(event);
    };
    return btn;
  }

  function renderRecords(entries: readonly { record: ReactionRecord; location?: string; match?: string }[], emptyText: string, compactEmpty = false): HTMLElement {
    const canWrite = !actions.blocked();
    if (!entries.length) {
      const empty = node('p', emptyText);
      empty.className = 'ps-empty' + (compactEmpty ? ' ps-empty--compact' : '');
      return empty;
    }

    const list = node('ul');
    list.className = 'ps-rxn-list';

    for (const { record, location, match } of entries) {
      const isActive = snapshot!.head.activeId === record.id;
      const isChecked = selected.has(record.id);
      const titleText = record.draft.reactionName || '未命名反应';
      const names = [...new Set(record.draft.reagents.map(reagent => reagent.name.trim()).filter(Boolean))];
      const metaParts = [
        location,
        record.archived ? '已归档' : '',
        record.experiment.status,
        match || names.slice(0, 4).join(' · '),
      ].filter(Boolean);
      const metaText = metaParts.join(' · ') || '尚未添加试剂';

      const row = node('li');
      row.className = 'ps-rxn'
        + (isActive ? ' is-active' : '')
        + (isChecked ? ' is-checked' : '')
        + (record.archived ? ' is-archived' : '');

      // 勾选框（悬停 / 聚焦 / 已选 / 批量态平滑展开）
      const checkWrap = node('span');
      checkWrap.className = 'ps-check-wrap';
      const pick = node('input');
      pick.type = 'checkbox';
      pick.className = 'ps-check';
      pick.checked = isChecked;
      pick.dataset.panelFocus = 'pick:' + record.id;
      pick.setAttribute('aria-label', '选中 ' + titleText);
      pick.onclick = event => event.stopPropagation();
      pick.onchange = () => {
        if (pick.checked) selected.add(record.id);
        else selected.delete(record.id);
        render();
      };
      checkWrap.append(pick);

      // 主内容两行：反应名 + 试剂摘要
      const main = node('div');
      main.className = 'ps-rxn-main';

      const openReaction = () => {
        if (!canWrite) return;
        run(() => mutate(data => {
          const item = data.records.find(candidate => candidate.id === record.id)!;
          item.accessedAt = new Date().toISOString();
          data.head.activeId = item.id;
          closeCompact(data);
        }));
      };

      const top = node('div');
      top.className = 'ps-rxn-top';

      const openBtn = node('button', titleText);
      openBtn.type = 'button';
      openBtn.className = 'ps-rxn-open';
      openBtn.title = titleText;
      openBtn.disabled = !canWrite;
      openBtn.dataset.panelFocus = record.id;
      openBtn.setAttribute('aria-current', String(isActive));
      openBtn.onclick = (event) => {
        event.stopPropagation();
        openReaction();
      };

      const meta = node('small', metaText);
      meta.className = 'ps-rxn-meta';
      meta.title = metaText;

      top.append(openBtn);
      main.append(top, meta);

      // 右侧星标 + 悬停 ··· 菜单
      const side = node('div');
      side.className = 'ps-rxn-side';

      const star = node('button');
      star.type = 'button';
      star.className = 'ps-star' + (record.favorite ? ' is-fav' : '');
      star.disabled = !canWrite;
      star.title = record.favorite ? '取消收藏' : '收藏反应';
      star.setAttribute('aria-label', record.favorite ? '取消收藏' : '收藏反应');
      star.setAttribute('aria-pressed', String(record.favorite));
      star.append(svgIcon('i-star'));
      star.onclick = (event) => {
        event.stopPropagation();
        run(() => mutate(data => {
          data.records.find(candidate => candidate.id === record.id)!.favorite = !record.favorite;
        }));
      };

      const actionsWrap = node('div');
      actionsWrap.className = 'ps-row-actions';
      const more = makeIconButton('i-more', '反应操作', () => {
        openContextMenu(more, row, [
          { label: '实验详情', action: () => run(() => experiment(record)) },
          { label: '复制为新反应', disabled: !canWrite, action: () => run(() => duplicate(record)) },
          { label: '移动到…', disabled: !canWrite, action: () => run(() => move(new Set([record.id]))) },
          { label: '另存为模板', disabled: !canWrite, action: () => run(() => editTemplate(undefined, record)) },
          { label: '导出 Excel', disabled: !canWrite, action: () => run(() => excel({ reactionId: record.id })) },
          { separator: true },
          {
            label: record.favorite ? '取消收藏' : '收藏反应',
            disabled: !canWrite,
            action: () => run(() => mutate(data => {
              data.records.find(candidate => candidate.id === record.id)!.favorite = !record.favorite;
            })),
          },
          {
            label: record.archived ? '恢复反应' : '归档反应',
            disabled: !canWrite,
            action: () => run(() => mutate(data => {
              data.records.find(candidate => candidate.id === record.id)!.archived = !record.archived;
            })),
          },
          {
            label: '删除反应',
            disabled: !canWrite,
            danger: true,
            action: () => run(async () => {
              if (!window.confirm('永久删除「' + titleText + '」？')) return;
              await mutate(data => {
                data.records = data.records.filter(item => item.id !== record.id);
                if (data.head.activeId === record.id) {
                  const next = data.records.find(item => !item.archived && data.head.projects.some(project => project.id === item.projectId && !project.archived));
                  if (next) data.head.activeId = next.id;
                  else addReaction(data, { projectId: DEFAULT_PROJECT, seriesId: null });
                }
              });
              selected.delete(record.id);
            }),
          },
        ]);
      });
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      actionsWrap.append(more);

      side.append(star, actionsWrap);
      row.append(checkWrap, main, side);

      row.onclick = () => openReaction();

      if (canWrite) {
        row.draggable = true;
        row.ondragstart = event => {
          dragged = record.id;
          row.classList.add('is-dragging');
          event.dataTransfer?.setData('text/plain', titleText);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        };
        row.ondragend = () => {
          dragged = null;
          row.classList.remove('is-dragging');
        };
      }

      list.append(row);
    }

    return list;
  }

  function renderRoutesSection(project: Project, routes: readonly StructureRoute[]): HTMLElement | null {
    if (!routes.length) return null;
    const key = 'routes:' + project.id;
    const open = !isCollapsed(key);
    const wrap = node('div');
    wrap.className = 'ps-routes';

    const head = node('div');
    head.className = 'ps-group-head ps-group-head--sub';
    head.dataset['open'] = String(open);

    const toggleBtn = node('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ps-group-toggle';
    toggleBtn.dataset.panelFocus = key;
    toggleBtn.setAttribute('aria-expanded', String(open));
    const labelSpan = node('span', '合成路线');
    labelSpan.className = 'ps-group-title';
    const countSpan = node('span', String(routes.length));
    countSpan.className = 'ps-count';
    toggleBtn.append(svgIcon('i-chevron-right', 'icon ps-chevron'), svgIcon('i-route', 'icon ps-sub-icon'), labelSpan, countSpan);
    toggleBtn.onclick = () => toggleCollapsed(key);

    const rowActions = node('div');
    rowActions.className = 'ps-row-actions';
    if (!project.archived) {
      rowActions.append(makeIconButton('i-plus', '导入路线到此项目', () => run(() => openStructure(project.id))));
    }
    head.append(toggleBtn, rowActions);
    wrap.append(head);

    if (open) {
      const list = node('ul');
      list.className = 'ps-route-list';
      for (const route of routes) {
        const item = node('li');
        item.className = 'ps-route-item';
        const openBtn = node('button');
        openBtn.type = 'button';
        openBtn.className = 'ps-route-open';
        openBtn.title = route.name + '（' + route.stepIds.length + ' 步' + (route.archived ? ' · 已归档' : '') + '）';
        openBtn.dataset.panelFocus = 'route:' + route.id;
        const nameEl = node('span', route.name);
        nameEl.className = 'ps-route-name';
        const stepsEl = node('span', route.stepIds.length + ' 步');
        stepsEl.className = 'ps-route-steps';
        openBtn.append(nameEl, stepsEl);
        openBtn.onclick = () => run(() => openStructure(project.id, route.id));

        const rActions = node('div');
        rActions.className = 'ps-row-actions';
        const archiveDisabled = actions.routeWriteBlock() !== null || project.archived;
        const more = makeIconButton('i-more', '路线操作', () => {
          openContextMenu(more, item, [
            { label: '打开路线', action: () => run(() => openStructure(project.id, route.id)) },
            {
              label: route.archived ? '恢复路线' : '归档路线',
              disabled: archiveDisabled,
              action: () => run(() => actions.changeRoutes(data => {
                const current = data.head.routes?.find(entry => entry.id === route.id);
                if (!current || current.revision !== route.revision || data.head.projects.find(p => p.id === current.projectId)?.archived) {
                  throw new Error('路线或项目已变化，请重新打开。');
                }
                current.archived = !current.archived;
                current.revision++;
              })),
            },
          ]);
        });
        more.setAttribute('aria-haspopup', 'menu');
        more.setAttribute('aria-expanded', 'false');
        rActions.append(more);
        item.append(openBtn, rActions);
        list.append(item);
      }
      wrap.append(list);
    }

    return wrap;
  }

  function renderSeriesGroup(project: Project, series: ReactionSeries, entries: ReactionRecord[]): HTMLElement {
    const canWrite = !actions.blocked();
    const key = 'series:' + series.id;
    const open = !isCollapsed(key);
    const target: Destination = { projectId: project.id, seriesId: series.id };

    const wrap = node('div');
    wrap.className = 'ps-series';

    const head = node('div');
    head.className = 'ps-group-head ps-group-head--sub';
    head.dataset['open'] = String(open);
    if (!project.archived) attachDropTarget(head, target);

    const toggleBtn = node('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'ps-group-toggle';
    toggleBtn.dataset.panelFocus = key;
    toggleBtn.setAttribute('aria-expanded', String(open));
    toggleBtn.title = series.description ? `${series.name}\n${series.description}` : series.name;
    const titleSpan = node('span', series.name);
    titleSpan.className = 'ps-group-title';
    const countSpan = node('span', String(entries.length));
    countSpan.className = 'ps-count';
    toggleBtn.append(svgIcon('i-chevron-right', 'icon ps-chevron'), svgIcon('i-folder', 'icon ps-sub-icon'), titleSpan, countSpan);
    toggleBtn.onclick = () => toggleCollapsed(key);

    const rowActions = node('div');
    rowActions.className = 'ps-row-actions';
    if (!project.archived) {
      rowActions.append(makeIconButton('i-plus', '在此系列新建反应', () => run(() => create(target)), !canWrite));
    }

    const reorder = (offset: number) => mutate(data => {
      const items = data.head.series;
      const indexes = items.flatMap((item, i) => item.projectId === project.id ? [i] : []);
      const at = indexes.findIndex(index => items[index]!.id === series.id);
      const current = indexes[at], other = indexes[at + offset];
      if (current !== undefined && other !== undefined) [items[current], items[other]] = [items[other]!, items[current]!];
    });

    const more = makeIconButton('i-more', '系列操作', () => {
      const items = snapshot!.head.series.filter(item => item.projectId === project.id);
      const pos = items.findIndex(item => item.id === series.id);
      openContextMenu(more, head, [
        ...(!project.archived ? [{ label: '在此系列新建反应', disabled: !canWrite, action: () => run(() => create(target)) }] : []),
        {
          label: '搜索本系列',
          action: () => {
            search = { ...defaultReactionSearch, project: project.id, series: series.id };
            filtersOpen = true;
            void ensureAliases();
            render();
          },
        },
        { separator: true },
        { label: '编辑系列', disabled: !canWrite, action: () => run(() => editSeries(project, series)) },
        { label: '系列上移', disabled: !canWrite || pos <= 0, action: () => run(() => reorder(-1)) },
        { label: '系列下移', disabled: !canWrite || pos < 0 || pos >= items.length - 1, action: () => run(() => reorder(1)) },
        { separator: true },
        {
          label: '删除系列',
          disabled: !canWrite,
          danger: true,
          action: () => run(async () => {
            if (window.confirm('删除此系列并将 ' + entries.length + ' 条反应移回项目？')) {
              await mutate(data => removeSeries(data, series.id));
            }
          }),
        },
      ]);
    });
    more.setAttribute('aria-haspopup', 'menu');
    more.setAttribute('aria-expanded', 'false');
    rowActions.append(more);

    head.append(toggleBtn, rowActions);
    wrap.append(head);

    if (open) {
      const body = node('div');
      body.className = 'ps-group-body';
      const visibleEntries = entries.filter(record => !record.archived || showArchived || record.id === snapshot!.head.activeId);
      body.append(renderRecords(visibleEntries.map(record => ({ record })), '此系列暂无反应', true));
      wrap.append(body);
    }

    return wrap;
  }

  function renderProjectTree(): DocumentFragment {
    const frag = document.createDocumentFragment();
    const { head, records } = snapshot!;
    const canWrite = !actions.blocked();
    let visibleProjects = 0;

    for (const [index, project] of head.projects.entries()) {
      if (project.archived && !showArchived) continue;
      visibleProjects++;
      const entries = records.filter(row => row.projectId === project.id);
      const visibleRoutes = (head.routes ?? []).filter(route => route.projectId === project.id && (showArchived || !route.archived));
      const allProjectRoutes = (head.routes ?? []).filter(route => route.projectId === project.id);
      const key = 'project:' + project.id;
      const open = !isCollapsed(key);
      const target: Destination = { projectId: project.id, seriesId: null };

      const group = node('section');
      group.className = 'ps-project';

      const headEl = node('div');
      headEl.className = 'ps-group-head' + (project.archived ? ' is-archived' : '');
      headEl.dataset['open'] = String(open);
      if (!project.archived) attachDropTarget(headEl, target);

      const toggleBtn = node('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ps-group-toggle';
      toggleBtn.dataset.panelFocus = key;
      toggleBtn.setAttribute('aria-expanded', String(open));
      toggleBtn.title = [project.name, project.archived ? '已归档' : '', project.description].filter(Boolean).join(' · ');

      const dot = node('span');
      dot.className = 'ps-dot';
      dot.style.backgroundColor = project.color;

      const titleSpan = node('span', project.name);
      titleSpan.className = 'ps-group-title';

      const countSpan = node('span', String(entries.length));
      countSpan.className = 'ps-count';

      toggleBtn.append(svgIcon('i-chevron-right', 'icon ps-chevron'), dot, titleSpan, countSpan);
      toggleBtn.onclick = () => toggleCollapsed(key);

      const rowActions = node('div');
      rowActions.className = 'ps-row-actions';
      if (!project.archived) {
        rowActions.append(makeIconButton('i-plus', '在此项目新建反应', () => run(() => create(target)), !canWrite));
      }

      const reorder = (offset: number) => mutate(data => {
        const i = data.head.projects.findIndex(item => item.id === project.id);
        const next = data.head.projects[i + offset];
        if (next) [data.head.projects[i], data.head.projects[i + offset]] = [next, data.head.projects[i]!];
      });

      const more = makeIconButton('i-more', '项目操作', () => {
        const menuEntries: MenuEntry[] = [
          ...(!project.archived ? [
            { label: '在此项目新建反应', disabled: !canWrite, action: () => run(() => create(target)) },
            { label: '新建系列', disabled: !canWrite, action: () => run(() => editSeries(project)) },
            { label: '导入合成路线到此项目', action: () => run(() => openStructure(project.id)) },
            { separator: true as const },
          ] : []),
          { label: '编辑项目', disabled: !canWrite, action: () => run(() => editProject(project)) },
          { label: '项目上移', disabled: !canWrite || index === 0, action: () => run(() => reorder(-1)) },
          { label: '项目下移', disabled: !canWrite || index >= head.projects.length - 1, action: () => run(() => reorder(1)) },
          { label: '导出项目 Excel', disabled: !canWrite, action: () => run(() => excel({ projectId: project.id })) },
        ];
        if (project.id !== DEFAULT_PROJECT) {
          menuEntries.push(
            { separator: true },
            {
              label: project.archived ? '恢复项目' : '归档项目',
              disabled: !canWrite,
              action: () => run(() => mutate(data => {
                const item = data.head.projects.find(row => row.id === project.id)!;
                item.archived = !item.archived;
              })),
            },
            {
              label: '删除项目',
              disabled: !canWrite,
              danger: true,
              action: () => run(async () => {
                const nSeries = head.series.filter(series => series.projectId === project.id).length;
                if (window.confirm('将 ' + entries.length + ' 条反应及 ' + allProjectRoutes.length + ' 条路线迁移至默认项目，再删除此项目及 ' + nSeries + ' 个系列？')) {
                  const migrate = (data: WorkspaceSnapshot) => removeProject(data, project.id);
                  if (allProjectRoutes.length) await actions.changeRoutes(migrate);
                  else await mutate(migrate);
                }
              }),
            },
          );
        }
        openContextMenu(more, headEl, menuEntries);
      });
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      rowActions.append(more);

      headEl.append(toggleBtn, rowActions);
      group.append(headEl);

      if (open) {
        const body = node('div');
        body.className = 'ps-group-body';
        const routesNode = renderRoutesSection(project, visibleRoutes);
        if (routesNode) body.append(routesNode);
        for (const series of head.series.filter(item => item.projectId === project.id)) {
          body.append(renderSeriesGroup(project, series, entries.filter(record => record.seriesId === series.id)));
        }
        const loose = entries.filter(record => record.seriesId === null && (showArchived || !record.archived || record.id === head.activeId));
        const hasSeriesOrRoutes = Boolean(routesNode) || head.series.some(item => item.projectId === project.id);
        if (loose.length || !hasSeriesOrRoutes) {
          body.append(renderRecords(loose.map(record => ({ record })), '暂无反应', true));
        }
        group.append(body);
      }

      frag.append(group);
    }

    if (!visibleProjects) {
      const empty = node('p', '暂无可显示的项目');
      empty.className = 'ps-empty';
      frag.append(empty);
    }
    return frag;
  }

  function renderTemplates(): DocumentFragment {
    const frag = document.createDocumentFragment();
    const canWrite = !actions.blocked();
    const query = templateQuery.normalize('NFKC').trim().toLowerCase();
    const matched = snapshot!.head.templates.filter(item =>
      (!item.archived || showArchived)
      && (!query || [item.name, item.description, item.category, item.tags]
        .some(field => field.normalize('NFKC').toLowerCase().includes(query))),
    );

    const header = node('div');
    header.className = 'ps-tpl-head';
    const count = node('span', `${matched.length} 个模板`);
    count.className = 'ps-tpl-count';
    const addBtn = button('新建模板', () => run(() => editTemplate()));
    addBtn.disabled = !canWrite;
    addBtn.prepend(svgIcon('i-plus'));
    header.append(count, addBtn);
    frag.append(header);

    if (!matched.length) {
      const empty = node('p', query ? '没有匹配的反应模板' : '暂无反应模板，可从任意反应「另存为模板」或点击上方新建');
      empty.className = 'ps-empty';
      frag.append(empty);
      return frag;
    }

    const list = node('ul');
    list.className = 'ps-tpl-list';
    for (const item of matched) {
      const card = node('li');
      card.className = 'ps-tpl-card';

      const top = node('div');
      top.className = 'ps-tpl-top';
      const name = node('span', item.name);
      name.className = 'ps-tpl-name';
      name.title = item.description ? `${item.name}\n${item.description}` : item.name;

      const rowActions = node('div');
      rowActions.className = 'ps-row-actions';
      const more = makeIconButton('i-more', '模板操作', () => {
        openContextMenu(more, card, [
          { label: '编辑模板', disabled: !canWrite, action: () => run(() => editTemplate(item)) },
          {
            label: '复制模板',
            disabled: !canWrite,
            action: () => run(() => mutate(data => {
              const id = crypto.randomUUID(), copyName = item.name.slice(0, 156) + ' 副本';
              data.head.templates.push({
                ...structuredClone(item), id, name: copyName, archived: false, favorite: false,
                draft: { ...structuredClone(item.draft), reactionId: id, reactionName: copyName },
              });
            })),
          },
          { separator: true },
          {
            label: item.favorite ? '取消模板收藏' : '收藏模板',
            disabled: !canWrite,
            action: () => run(() => mutate(data => {
              data.head.templates.find(template => template.id === item.id)!.favorite = !item.favorite;
            })),
          },
          {
            label: item.archived ? '恢复模板' : '归档模板',
            disabled: !canWrite,
            action: () => run(() => mutate(data => {
              data.head.templates.find(template => template.id === item.id)!.archived = !item.archived;
            })),
          },
          {
            label: '删除模板',
            disabled: !canWrite,
            danger: true,
            action: () => run(async () => {
              if (window.confirm('永久删除模板「' + item.name + '」？用它创建的反应将保留。')) {
                await mutate(data => { data.head.templates = data.head.templates.filter(template => template.id !== item.id); });
              }
            }),
          },
        ]);
      });
      more.setAttribute('aria-haspopup', 'menu');
      more.setAttribute('aria-expanded', 'false');
      rowActions.append(more);
      top.append(name, rowActions);

      const metaText = [item.category, item.tags, item.favorite ? '★ 已收藏' : '', item.archived ? '已归档' : ''].filter(Boolean).join(' · ') || '通用反应模板';
      const meta = node('small', metaText);
      meta.className = 'ps-tpl-meta';
      meta.title = metaText;

      const foot = node('div');
      foot.className = 'ps-tpl-foot';
      const use = button('从模板新建反应', () => run(() => fromTemplate(item)));
      use.className = 'btn btn--small btn--primary';
      use.disabled = !canWrite || item.archived;
      foot.append(use);

      card.append(top, meta, foot);
      list.append(card);
    }
    frag.append(list);
    return frag;
  }

  /* ------------------------------------------------------------------------
     局部重绘滚动区（支持中文 IME 搜索输入零打断）
     ------------------------------------------------------------------------ */
  let scrollHost: HTMLElement | null = null;

  function renderBody(): void {
    if (!snapshot || !scrollHost) return;
    closeContextMenu(false);
    const savedScroll = scrollHost.scrollTop;
    scrollHost.replaceChildren();

    if (tab === 'templates') {
      scrollHost.append(renderTemplates());
    } else if (isSearchActive()) {
      const results = findReactions(snapshot, search, aliases);
      scrollHost.append(renderRecords(results, '没有找到匹配的反应记录'));
    } else if (tab === 'recent' || tab === 'favorites') {
      const options: ReactionSearch = {
        ...defaultReactionSearch,
        archived: showArchived ? 'include' : 'exclude',
        favorites: tab === 'favorites',
        sort: 'recent',
      };
      const results = findReactions(snapshot, options, aliases);
      scrollHost.append(renderRecords(results, tab === 'favorites' ? '暂无收藏反应，点击反应行右侧星标即可收藏' : '暂无最近使用的反应'));
    } else {
      scrollHost.append(renderProjectTree());
    }
    scrollHost.scrollTop = savedScroll;
  }

  /* ------------------------------------------------------------------------
     构建折叠式 2 列高级筛选卡片
     ------------------------------------------------------------------------ */
  function buildFiltersCard(): HTMLElement {
    const { head } = snapshot!;
    const card = node('div');
    card.className = 'ps-filters';
    card.setAttribute('aria-label', '高级搜索筛选');

    const addSelect = <K extends keyof ReactionSearch>(key: K, labelText: string, choices: [ReactionSearch[K], string][], wide = false) => {
      const wrap = node('label', labelText);
      wrap.className = 'ps-filter-field' + (wide ? ' ps-filter-field--wide' : '');
      const select = node('select');
      for (const [choice, text] of choices) select.add(new Option(text, String(choice)));
      select.value = String(search[key]);
      select.onchange = () => {
        search[key] = choices.find(([choice]) => String(choice) === select.value)![0];
        void ensureAliases();
        if (key === 'project') {
          search.series = '';
          render();
        } else {
          renderBody();
        }
      };
      wrap.append(select);
      card.append(wrap);
    };

    addSelect('project', '项目', [['', '全部项目'], ...head.projects.map(project => [project.id, project.name] as [string, string])]);
    addSelect('series', '系列', [['', '全部系列'], ...head.series.filter(item => !search.project || item.projectId === search.project)
      .map(item => [item.id, item.name] as [string, string])]);
    addSelect('status', '实验状态', [['', '所有状态'], ...reactionStatuses.map(status => [status, status] as [string, string])]);
    addSelect('sort', '排序', [['modified', '最近修改'], ['created', '最近创建'], ['name', '名称']]);
    addSelect('archived', '归档状态', [['exclude', '排除已归档'], ['include', '包含已归档'], ['only', '仅已归档']]);
    addSelect('favorites', '收藏状态', [[false, '全部'], [true, '仅收藏']]);
    addSelect('dateField', '日期口径', [['modified', '修改日期'], ['created', '创建日期']], true);

    for (const key of ['from', 'to'] as const) {
      const wrap = node('label', key === 'from' ? '起始日期' : '结束日期');
      wrap.className = 'ps-filter-field';
      const dateInput = node('input');
      dateInput.type = 'date';
      dateInput.value = search[key];
      dateInput.onchange = () => {
        search[key] = dateInput.value;
        void ensureAliases();
        renderBody();
      };
      wrap.append(dateInput);
      card.append(wrap);
    }

    const actionsRow = node('div');
    actionsRow.className = 'ps-filter-actions';
    const resetBtn = button('重置筛选', () => {
      search = { ...defaultReactionSearch, query: search.query };
      render();
    });
    resetBtn.className = 'btn btn--small btn--ghost';
    actionsRow.append(resetBtn);
    card.append(actionsRow);

    return card;
  }

  /* ------------------------------------------------------------------------
     右边缘隐形拖拽调宽热区（220–380px，双击恢复 248px）
     ------------------------------------------------------------------------ */
  function buildResizer(): HTMLElement {
    const resizer = node('div');
    resizer.className = 'ps-resizer';
    resizer.title = '拖动调整侧栏宽度 · 双击恢复默认';
    resizer.setAttribute('aria-hidden', 'true');

    let dragState: { pointerId: number; startX: number; startWidth: number; width: number } | null = null;

    resizer.addEventListener('pointerdown', (event) => {
      if (compact.matches || event.button !== 0 || !snapshot) return;
      event.preventDefault();
      const startWidth = Math.round(panel.getBoundingClientRect().width) || clampWidth(snapshot.head.panel.width);
      dragState = { pointerId: event.pointerId, startX: event.clientX, startWidth, width: startWidth };
      resizer.setPointerCapture(event.pointerId);
      document.body.classList.add('is-resizing-project');
    });

    resizer.addEventListener('pointermove', (event) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const next = clampWidth(dragState.startWidth + (event.clientX - dragState.startX));
      if (next === dragState.width) return;
      dragState.width = next;
      localWidthOverride = next;
      workspace.style.setProperty('--project-width', next + 'px');
    });

    const commitDrag = (event: PointerEvent) => {
      if (!dragState || event.pointerId !== dragState.pointerId) return;
      const finalWidth = dragState.width;
      dragState = null;
      document.body.classList.remove('is-resizing-project');
      if (resizer.hasPointerCapture(event.pointerId)) resizer.releasePointerCapture(event.pointerId);
      if (snapshot && !actions.blocked() && finalWidth !== snapshot.head.panel.width) {
        run(() => mutate(data => { data.head.panel.width = finalWidth; }));
      }
    };

    resizer.addEventListener('pointerup', commitDrag);
    resizer.addEventListener('pointercancel', commitDrag);

    resizer.addEventListener('dblclick', () => {
      if (compact.matches || !snapshot) return;
      localWidthOverride = DEFAULT_SIDEBAR_WIDTH;
      workspace.style.setProperty('--project-width', DEFAULT_SIDEBAR_WIDTH + 'px');
      if (!actions.blocked() && snapshot.head.panel.width !== DEFAULT_SIDEBAR_WIDTH) {
        run(() => mutate(data => { data.head.panel.width = DEFAULT_SIDEBAR_WIDTH; }));
      }
    });

    return resizer;
  }

  /* ------------------------------------------------------------------------
     主渲染入口
     ------------------------------------------------------------------------ */
  function render(): void {
    closeContextMenu(false);
    if (!snapshot) {
      toggle.disabled = true;
      panel.hidden = true;
      return;
    }

    const { head } = snapshot;
    const canWrite = !actions.blocked();
    toggle.disabled = false;

    const visible = compact.matches ? localCompact() : !head.panel.hidden;
    const focused = panel.contains(document.activeElement);
    const prevScroll = scrollHost?.scrollTop ?? 0;

    panel.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
    workspace.classList.toggle('projects-open', visible);
    const widthPx = clampWidth(localWidthOverride ?? head.panel.width);
    workspace.style.setProperty('--project-width', widthPx + 'px');
    panel.classList.toggle('has-selection', selected.size > 0);

    if (!visible) {
      if (focused) toggle.focus();
      return;
    }

    const focusKey = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
      ? document.activeElement.dataset.panelFocus
      : undefined;

    // 1. 极简头栏
    const header = node('header');
    header.className = 'ps-header';
    const title = node('h2', '项目与反应');
    title.className = 'ps-title';

    const headerActions = node('div');
    headerActions.className = 'ps-header-actions';

    const newRxnBtn = node('button');
    newRxnBtn.type = 'button';
    newRxnBtn.className = 'btn btn--primary ps-new-rxn';
    newRxnBtn.disabled = !canWrite;
    newRxnBtn.title = '在默认项目新建反应';
    newRxnBtn.append(svgIcon('i-plus'), document.createTextNode('新建反应'));
    newRxnBtn.onclick = () => run(() => create({ projectId: DEFAULT_PROJECT, seriesId: null }));

    const newProjBtn = node('button');
    newProjBtn.type = 'button';
    newProjBtn.className = 'btn btn--small btn--ghost btn--icon';
    newProjBtn.disabled = !canWrite;
    newProjBtn.title = '新建项目';
    newProjBtn.setAttribute('aria-label', '新建项目');
    newProjBtn.append(svgIcon('i-folder-plus'));
    newProjBtn.onclick = () => run(() => editProject());

    headerActions.append(newRxnBtn, newProjBtn);
    header.append(title, headerActions);

    // 2. 控制区：内联搜索 + 折叠筛选 + 4 段切换 + 归档开关
    const controls = node('div');
    controls.className = 'ps-controls';

    const searchRow = node('div');
    searchRow.className = 'ps-search-row';

    const searchBox = node('div');
    searchBox.className = 'ps-search-box';

    const searchInput = node('input');
    searchInput.type = 'search';
    searchInput.className = 'ps-search-input';
    searchInput.placeholder = tab === 'templates' ? '搜索模板名称、分类或标签…' : '搜索反应、试剂或项目…';
    searchInput.value = tab === 'templates' ? templateQuery : search.query;
    searchInput.autocomplete = 'off';
    searchInput.dataset.panelFocus = 'search-query';
    searchInput.setAttribute('aria-label', tab === 'templates' ? '搜索模板名称、分类或标签' : '搜索反应、试剂或项目');

    const clearBtn = node('button');
    clearBtn.type = 'button';
    clearBtn.className = 'ps-search-clear';
    clearBtn.title = '清空搜索';
    clearBtn.setAttribute('aria-label', '清空搜索');
    clearBtn.hidden = searchInput.value.length === 0;
    clearBtn.append(svgIcon('i-x'));

    searchInput.oninput = () => {
      clearBtn.hidden = searchInput.value.length === 0;
      if (tab === 'templates') {
        templateQuery = searchInput.value;
      } else {
        search.query = searchInput.value;
        if (search.query.trim()) void ensureAliases();
      }
      renderBody();
    };

    clearBtn.onclick = () => {
      searchInput.value = '';
      clearBtn.hidden = true;
      if (tab === 'templates') templateQuery = '';
      else search.query = '';
      renderBody();
      searchInput.focus();
    };

    searchBox.append(svgIcon('i-search', 'icon ps-search-icon'), searchInput, clearBtn);
    searchRow.append(searchBox);

    if (tab !== 'templates') {
      const filterBtn = node('button');
      filterBtn.type = 'button';
      filterBtn.className = 'btn btn--small btn--ghost btn--icon ps-filter-btn' + (hasActiveFilters() ? ' has-active' : '');
      filterBtn.title = filtersOpen ? '收起高级筛选' : '展开高级筛选与排序';
      filterBtn.setAttribute('aria-label', '搜索筛选与排序');
      filterBtn.setAttribute('aria-expanded', String(filtersOpen));
      filterBtn.setAttribute('aria-pressed', String(filtersOpen));
      filterBtn.append(svgIcon('i-filter'));
      filterBtn.onclick = () => {
        filtersOpen = !filtersOpen;
        if (filtersOpen) void ensureAliases();
        render();
      };
      searchRow.append(filterBtn);
    }

    controls.append(searchRow);
    if (tab !== 'templates' && filtersOpen) {
      controls.append(buildFiltersCard());
    }

    // 分段控制器：[ 项目 | 最近 | 收藏 | 模板 ] + 归档显示开关
    const navRow = node('div');
    navRow.className = 'ps-nav-row';

    const seg = node('div');
    seg.className = 'seg-group';
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '侧栏视图切换');
    const tabs: readonly [SidebarTab, string][] = [
      ['projects', '项目'],
      ['recent', '最近'],
      ['favorites', '收藏'],
      ['templates', '模板'],
    ];
    for (const [key, labelText] of tabs) {
      const btn = node('button', labelText);
      btn.type = 'button';
      btn.className = 'seg-btn';
      btn.dataset.panelFocus = 'view:' + key;
      btn.setAttribute('aria-pressed', String(tab === key));
      btn.onclick = () => {
        if (tab === key) return;
        tab = key;
        if (key === 'templates') filtersOpen = false;
        render();
      };
      seg.append(btn);
    }

    const archiveBtn = node('button');
    archiveBtn.type = 'button';
    archiveBtn.className = 'btn btn--small btn--ghost btn--icon ps-archive-btn';
    archiveBtn.title = showArchived ? '隐藏已归档项目与反应' : '显示已归档项目与反应';
    archiveBtn.setAttribute('aria-label', showArchived ? '隐藏归档' : '显示已归档');
    archiveBtn.setAttribute('aria-pressed', String(showArchived));
    archiveBtn.append(svgIcon('i-archive'));
    archiveBtn.onclick = () => {
      showArchived = !showArchived;
      render();
    };

    navRow.append(seg, archiveBtn);
    controls.append(navRow);

    if (!canWrite) {
      const readonlyBanner = node('p', '本页只读，请在持有编辑锁的页面保存。');
      readonlyBanner.className = 'ps-banner ps-banner--warn';
      controls.append(readonlyBanner);
    }

    const status = node('p', notice);
    status.className = 'ps-banner ps-banner--status';
    status.setAttribute('role', 'status');
    controls.append(status);

    // 3. 弹性树滚动区
    scrollHost = node('div');
    scrollHost.className = 'ps-scroll';
    scrollHost.addEventListener('scroll', () => closeContextMenu(false), { passive: true });
    renderBody();
    scrollHost.scrollTop = prevScroll;

    const children: HTMLElement[] = [header, controls, scrollHost];

    // 4. 批量移动浮动条（仅选中 >= 1 条反应时显现）
    if (selected.size > 0) {
      const batchBar = node('div');
      batchBar.className = 'ps-batch-bar';
      const batchLabel = node('span', `已选 ${selected.size} 条反应`);
      const batchActions = node('div');
      batchActions.className = 'ps-batch-actions';

      const moveBtn = button('移动…', () => run(() => move(new Set(selected))));
      moveBtn.className = 'btn btn--small btn--primary';
      moveBtn.disabled = !canWrite;
      const cancelBtn = button('取消', () => {
        selected.clear();
        render();
      });
      cancelBtn.className = 'btn btn--small btn--ghost';
      batchActions.append(moveBtn, cancelBtn);
      batchBar.append(batchLabel, batchActions);
      children.push(batchBar);
    }

    // 5. 固定沉底：当前实验设置坞（计划规模 + 当前实验详情）
    const activeRecord = active();
    if (activeRecord) {
      const footer = node('footer');
      footer.className = 'ps-footer';

      const caption = node('div');
      caption.className = 'ps-footer-caption';
      const activeName = activeRecord.draft.reactionName || '未命名反应';
      const nameSpan = node('span', activeName);
      nameSpan.className = 'ps-footer-name';
      nameSpan.title = activeName;
      caption.append(document.createTextNode('当前实验 ·'), nameSpan);

      const footerActions = node('div');
      footerActions.className = 'ps-footer-actions';

      const scaleBtn = node('button');
      scaleBtn.type = 'button';
      scaleBtn.className = 'btn btn--small';
      scaleBtn.disabled = !canWrite;
      scaleBtn.append(svgIcon('i-sliders'), document.createTextNode('计划规模'));
      scaleBtn.onclick = () => run(plan);

      const detailBtn = node('button');
      detailBtn.type = 'button';
      detailBtn.className = 'btn btn--small';
      detailBtn.setAttribute('aria-label', '当前实验详情');
      detailBtn.append(svgIcon('i-file'), document.createTextNode('实验详情'));
      detailBtn.onclick = () => run(() => experiment(activeRecord));

      footerActions.append(scaleBtn, detailBtn);
      footer.append(caption, footerActions);
      children.push(footer);
    }

    // 6. 右边缘拖拽调宽热区
    children.push(buildResizer());

    panel.replaceChildren(...children);

    if (focusKey) {
      panel.querySelector<HTMLElement>('[data-panel-focus="' + CSS.escape(focusKey) + '"]')?.focus();
    }
  }

  toggle.onclick = () => {
    if (!snapshot) return;
    if (actions.blocked()) {
      if (compact.matches) compactOverride = !localCompact();
      else snapshot.head.panel.hidden = !snapshot.head.panel.hidden;
      render();
    } else run(() => mutate(data => {
      if (compact.matches) data.head.panel.compactOpen = !data.head.panel.compactOpen;
      else data.head.panel.hidden = !data.head.panel.hidden;
    }));
  };
  compact.addEventListener('change', render);

  return (next: WorkspaceSnapshot | null) => {
    snapshot = next;
    if (next) localWidthOverride = undefined;
    render();
  };
}
