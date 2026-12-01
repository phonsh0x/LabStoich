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

export function mountProjectPanel(actions: ProjectPanelActions) {
  const panel = document.querySelector<HTMLElement>('#project-panel')!, toggle = document.querySelector<HTMLButtonElement>('#toggle-project-panel')!;
  const workspace = document.querySelector<HTMLElement>('#workspace')!;
  const compact = window.matchMedia('(max-width: 1439px)');
  let snapshot: WorkspaceSnapshot | null = null, working = false, notice = '';
  const selected = new Set<string>();
  let showArchived = false;
  let view: 'projects' | 'search' | 'recent' | 'favorites' | 'templates' = 'projects';
  let search = { ...defaultReactionSearch }, templateQuery = '';
  let builtIn: readonly Compound[] | undefined, aliases: ReadonlyMap<string, readonly string[]> = new Map();
  let dragged: string | null = null;
  let compactOverride: boolean | undefined;

  const run = (action: () => Promise<void> | void) => {
    if (working) return;
    working = true;
    void Promise.resolve().then(action).then(() => { notice = ''; }).catch(error => { notice = String(error instanceof Error ? error.message : error); })
      .finally(() => { working = false; render(); });
  };
  const mutate = (change: Change) => actions.change(change);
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
  const toolsButton = document.getElementById('btn-chem-tools')!;
  toolsButton.onclick = () => run(async () => {
    const { openChemTools } = await import('./chem-tools');
    openChemTools({ load: toolCompounds, workspace: () => snapshot, blocked: actions.blocked, apply: applyToolExperiment,
      notes: applyToolNotes, recipe: async exit => {
        const { openRecipeBook } = await import('./recipe-book');
        openRecipeBook({ blocked: actions.blocked, current: () => snapshot, mutate }, exit);
      },
    });
  });
  document.getElementById('btn-structure-import')!.onclick = () => run(() => openStructure());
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

  function routeList(project: Project, routes: readonly StructureRoute[]) {
    const group = node('details');
    group.open = true;
    group.append(node('summary', '合成路线 · ' + routes.length + ' 条'));
    if (!project.archived) group.append(button('导入路线到此项目', () => run(() => openStructure(project.id))));
    const list = node('ul');
    for (const route of routes) {
      const entry = node('li');
      const open = button('打开路线 · ' + route.name, () => run(() => openStructure(project.id, route.id)));
      open.dataset.panelFocus = 'route:' + route.id;
      const archive = button(route.archived ? '恢复路线' : '归档路线', () => run(() => actions.changeRoutes(data => {
        const current = data.head.routes?.find(item => item.id === route.id);
        if (!current || current.revision !== route.revision || data.head.projects.find(item => item.id === current.projectId)?.archived) {
          throw new Error('路线或项目已变化，请重新打开。');
        }
        current.archived = !current.archived;
        current.revision++;
      })));
      archive.disabled = actions.routeWriteBlock() !== null || project.archived;
      entry.append(open, node('small', route.stepIds.length + ' 步' + (route.archived ? ' · 已归档' : '')), archive);
      list.append(entry);
    }
    group.append(list);
    return group;
  }
  const toolbar = (...items: HTMLElement[]) => { const group = node('div'); group.className = 'project-toolbar'; group.append(...items); return group; };
  const active = () => snapshot?.records.find(row => row.id === snapshot?.head.activeId);
  const localCompact = () => compactOverride ?? snapshot?.head.panel.compactOpen ?? false;
  const closeCompact = (data: WorkspaceSnapshot) => { if (compact.matches) data.head.panel.compactOpen = false; };

  async function editProject(existing?: Project) {
    const form = await formDialog(existing ? '编辑项目' : '新建项目', [
      { key: 'name', label: '项目名称', value: existing?.name ?? '' },
      { key: 'short', label: '简称（1–16 位字母、数字、下划线或连字符）', value: existing?.short ?? '' },
      { key: 'description', label: '描述', value: existing?.description ?? '', kind: 'textarea' },
      { key: 'notes', label: '备注', value: existing?.notes ?? '', kind: 'textarea' },
      { key: 'color', label: '识别色', value: existing?.color ?? '#5169a0', kind: 'color' },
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
    const workspace = actions.blocked() ? snapshot! : await actions.savedSnapshot();
    record = workspace.records.find(row => row.id === record.id) ?? record;
    let setup: YieldSetup | undefined = record.experiment.yieldSetup;
    const read = (data: FormData) => {
      const details = readExperiment(data, experimentFields);
      if (setup && details.productMass !== undefined && details.automaticProductMmol !== undefined) {
        throw new Error('自动产率只能填写收得质量或替代产物量中的一项。');
      }
      return details;
    };
    const { mountReactionYield } = await import('./reaction-yield');
    const project = workspace.head.projects.find(item => item.id === record.projectId)!;
    const series = workspace.head.series.find(item => item.id === record.seriesId);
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
          const summary = node('details');
          summary.append(node('summary', use.recipe.name + ' · ' + use.target + ' ' + use.recipe.basis.unit),
            node('p', [use.recipe.source, use.recipe.notes].filter(Boolean).join(' · ')));
          const list = node('ul');
          try {
            for (const item of scaleRecipe(use.recipe, use.target)) list.append(node('li',
              [item.name, recipeMethods[item.method], item.scaled ?? item.amount, item.unit].join(' · ')));
          } catch (error) { list.append(node('li', error instanceof Error ? error.message : String(error))); }
          summary.append(list);
          recipes.append(summary);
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
    const plan = readAmount(form, 'scale', value(form, 'unit'));
    const recorded = readExperiment(form, reusableFields);
    await mutate(data => {
      const copying = value(form, 'base') === 'active';
      const from = data.records.find(item => item.id === (copying ? data.head.activeId : source?.id));
      const id = template?.id ?? crypto.randomUUID(), now = new Date().toISOString(), row = blankReactionRow();
      const material = from ? copyPlanDraft(from.draft) : template?.draft
        ?? { schemaVersion: 1 as const, reactionId: id, reactionName: name, revision: 1, updatedAt: now, baselineReagentId: row.id, reagents: [row] };
      const next: ReactionTemplate = { id, name, description, category, tags, favorite: template?.favorite ?? false, archived: template?.archived ?? false,
        sourceId: from?.id ?? template?.sourceId ?? null, draft: withScale({ ...material, reactionId: id, reactionName: name, updatedAt: now }, plan),
        experiment: { ...reusableExperiment(from?.experiment ?? reuse), ...recorded } };
      const index = data.head.templates.findIndex(item => item.id === id);
      if (index < 0) data.head.templates.push(next);
      else data.head.templates[index] = next;
    });
    view = 'templates';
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
    view = 'projects';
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

  type Command = (label: string, action: () => Promise<void> | void) => HTMLButtonElement;

  function dropTarget(element: HTMLElement, target: Destination) {
    if (actions.blocked()) return;
    element.ondragover = event => {
      if (!dragged) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    };
    element.ondrop = event => {
      if (!dragged) return;
      event.preventDefault();
      const id = dragged;
      dragged = null;
      run(() => moveTo(new Set([id]), target));
    };
  }

  function renderRecords(entries: readonly { record: ReactionRecord; location?: string; match?: string }[], command: Command) {
    const list = node('ul'), canWrite = !actions.blocked();
    for (const { record, location, match } of entries) {
      const row = node('li'), pick = node('input'); pick.type = 'checkbox'; pick.checked = selected.has(record.id);
      pick.dataset.panelFocus = 'pick:' + record.id;
      pick.setAttribute('aria-label', '选中 ' + record.draft.reactionName);
      pick.onchange = () => { if (pick.checked) selected.add(record.id); else selected.delete(record.id); render(); };
      const open = command(record.draft.reactionName || '未命名反应', () => mutate(data => {
        const item = data.records.find(candidate => candidate.id === record.id)!;
        item.accessedAt = new Date().toISOString();
        data.head.activeId = item.id;
        closeCompact(data);
      }));
      open.dataset.panelFocus = record.id;
      open.setAttribute('aria-current', String(snapshot!.head.activeId === record.id));
      if (canWrite) {
        open.draggable = true;
        open.ondragstart = event => {
          dragged = record.id;
          event.dataTransfer?.setData('text/plain', record.draft.reactionName);
          if (event.dataTransfer) event.dataTransfer.effectAllowed = 'move';
        };
        open.ondragend = () => { dragged = null; };
      }
      const names = [...new Set(record.draft.reagents.map(reagent => reagent.name.trim()).filter(Boolean))];
      const options = node('details'); options.append(node('summary', '反应操作'), toolbar(
        button('实验详情', () => run(() => experiment(record))), command('复制', () => duplicate(record)),
        command('移动', () => move(new Set([record.id]))), command('另存为模板', () => editTemplate(undefined, record)),
        command('导出 Excel', () => excel({ reactionId: record.id })),
        command(record.favorite ? '取消收藏' : '收藏反应', () => mutate(data => {
          data.records.find(candidate => candidate.id === record.id)!.favorite = !record.favorite;
        })),
        command(record.archived ? '恢复反应' : '归档反应', () => mutate(data => {
          data.records.find(candidate => candidate.id === record.id)!.archived = !record.archived;
        })),
        command('删除反应', async () => {
          if (!window.confirm('永久删除「' + record.draft.reactionName + '」？')) return;
          await mutate(data => {
            data.records = data.records.filter(item => item.id !== record.id);
            if (data.head.activeId === record.id) {
              const next = data.records.find(item => !item.archived && data.head.projects.some(project => project.id === item.projectId && !project.archived));
              if (next) data.head.activeId = next.id;
              else addReaction(data, { projectId: DEFAULT_PROJECT, seriesId: null });
            }
          });
          selected.delete(record.id);
        })));
      row.append(pick, open);
      const summary = [location, record.favorite ? '已收藏' : '', record.archived ? '已归档' : '', record.experiment.status,
        match || names.slice(0, 4).join(' · ')].filter(Boolean);
      if (summary.length) {
        const text = node('small', summary.join(' · '));
        text.className = 'reaction-summary';
        row.append(text);
      }
      row.append(options); list.append(row);
    }
    if (!entries.length) list.append(node('li', '暂无反应'));
    return list;
  }

  function templateList(command: Command) {
    const searchInput = node('input');
    searchInput.type = 'search'; searchInput.value = templateQuery;
    const label = node('label', '搜索模板名称、分类或标签'); label.append(searchInput);
    const result = node('ul');
    const update = () => {
      result.replaceChildren();
      for (const item of snapshot!.head.templates) {
        if (item.archived && !showArchived || ![item.name, item.description, item.category, item.tags]
          .some(field => field.normalize('NFKC').toLowerCase().includes(templateQuery.normalize('NFKC').trim().toLowerCase()))) continue;
        const row = node('li'), title = node('strong', item.name);
        row.append(title, node('small', [item.category, item.tags, item.favorite ? '已收藏' : '', item.archived ? '已归档' : ''].filter(Boolean).join(' · ')));
        const use = command('从模板新建反应', () => fromTemplate(item)); use.disabled ||= item.archived;
        row.append(toolbar(use, command('编辑模板', () => editTemplate(item)),
          command('复制模板', () => mutate(data => {
            const id = crypto.randomUUID(), name = item.name.slice(0, 156) + ' 副本';
            data.head.templates.push({ ...structuredClone(item), id, name, archived: false, favorite: false,
              draft: { ...structuredClone(item.draft), reactionId: id, reactionName: name } });
          })),
          command(item.favorite ? '取消模板收藏' : '收藏模板', () => mutate(data => {
            data.head.templates.find(template => template.id === item.id)!.favorite = !item.favorite;
          })),
          command(item.archived ? '恢复模板' : '归档模板', () => mutate(data => {
            data.head.templates.find(template => template.id === item.id)!.archived = !item.archived;
          })),
          command('删除模板', async () => {
            if (window.confirm('永久删除模板「' + item.name + '」？用它创建的反应将保留。')) {
              await mutate(data => { data.head.templates = data.head.templates.filter(template => template.id !== item.id); });
            }
          })));
        result.append(row);
      }
      if (!result.children.length) result.append(node('li', '暂无匹配模板'));
    };
    searchInput.oninput = () => { templateQuery = searchInput.value; update(); };
    update();
    panel.append(command('新建模板', () => editTemplate()), label, result);
  }

  async function searchView() {
    view = 'search';
    if (!builtIn) {
      const library = await import('../catalog/library');
      builtIn = library.loadCatalog().entries.map(entry => entry.compound);
    }
    aliases = aliasesByIdentity([...builtIn, ...await actions.compounds()]);
  }

  function searchList(command: Command) {
    const result = node('div'), { head } = snapshot!;
    const update = () => {
      const options = view === 'search' ? search : { ...defaultReactionSearch, archived: showArchived ? 'include' as const : 'exclude' as const,
        favorites: view === 'favorites', sort: 'recent' as const };
      result.replaceChildren(renderRecords(findReactions(snapshot!, options, aliases), command));
    };
    if (view === 'search') {
      const input = node('input'); input.type = 'search'; input.value = search.query; input.dataset.panelFocus = 'search-query';
      const label = node('label', '搜索反应、试剂、项目或备注'); label.append(input); panel.append(label);
      input.oninput = () => { search.query = input.value; update(); };
      const filters = node('details'); filters.append(node('summary', '搜索筛选与排序'));
      filters.open = !!(search.project || search.series || search.status || search.from || search.to || search.favorites || search.archived !== 'exclude');
      const selector = <K extends keyof ReactionSearch>(key: K, name: string, choices: [ReactionSearch[K], string][]) => {
        const label = node('label', name), select = node('select');
        for (const [choice, text] of choices) select.add(new Option(text, String(choice)));
        select.value = String(search[key]);
        select.onchange = () => {
          search[key] = choices.find(([choice]) => String(choice) === select.value)![0];
          if (key === 'project') { search.series = ''; render(); }
          else update();
        };
        label.append(select); filters.append(label);
      };
      selector('project', '项目', [['', '全部项目'], ...head.projects.map(project => [project.id, project.name] as [string, string])]);
      selector('series', '系列', [['', '全部系列'], ...head.series.filter(item => !search.project || item.projectId === search.project)
        .map(item => [item.id, item.name] as [string, string])]);
      selector('status', '实验状态', [['', '所有状态'], ...reactionStatuses.map(status => [status, status] as [string, string])]);
      selector('dateField', '日期口径', [['modified', '修改日期'], ['created', '创建日期']]);
      for (const key of ['from', 'to'] as const) {
        const label = node('label', key === 'from' ? '起始日期' : '结束日期'), input = node('input');
        input.type = 'date'; input.value = search[key];
        input.onchange = () => { search[key] = input.value; update(); };
        label.append(input); filters.append(label);
      }
      selector('archived', '归档状态', [['exclude', '排除已归档'], ['include', '包含已归档'], ['only', '仅已归档']]);
      selector('favorites', '收藏状态', [[false, '全部'], [true, '仅收藏']]);
      selector('sort', '排序', [['modified', '最近修改'], ['created', '最近创建'], ['name', '名称']]);
      panel.append(filters);
    }
    panel.append(result); update();
  }

  function setCollapsed(group: HTMLDetailsElement, summary: HTMLElement, key: string) {
    summary.dataset.panelFocus = key;
    group.open = !snapshot!.head.panel.collapsed.includes(key);
    summary.onclick = event => {
      if (actions.blocked()) return;
      event.preventDefault();
      run(() => mutate(data => { data.head.panel.collapsed = group.open ? [...data.head.panel.collapsed, key]
        : data.head.panel.collapsed.filter(id => id !== key); }));
    };
  }

  function seriesGroup(project: Project, series: ReactionSeries, entries: ReactionRecord[], command: Command) {
    const group = node('details'), target = { projectId: project.id, seriesId: series.id };
    const summary = node('summary', series.name + ' · ' + entries.length + ' 条');
    setCollapsed(group, summary, 'series:' + series.id);
    group.append(summary);
    if (series.description) group.append(node('p', series.description));
    const reorder = (offset: number) => mutate(data => {
      const items = data.head.series;
      const indexes = items.flatMap((item, i) => item.projectId === project.id ? [i] : []);
      const at = indexes.findIndex(index => items[index]!.id === series.id);
      const current = indexes[at], other = indexes[at + offset];
      if (current !== undefined && other !== undefined) [items[current], items[other]] = [items[other]!, items[current]!];
    });
    const operations = node('details');
    operations.append(node('summary', '系列操作'), toolbar(command('编辑系列', () => editSeries(project, series)),
      command('系列上移', () => reorder(-1)), command('系列下移', () => reorder(1)),
      command('删除系列', async () => {
        if (window.confirm('删除此系列并将 ' + entries.length + ' 条反应移回项目？')) await mutate(data => removeSeries(data, series.id));
      }),
      button('搜索本系列', () => run(async () => { search = { ...defaultReactionSearch, project: project.id, series: series.id }; await searchView(); }))));
    group.append(operations);
    if (!project.archived) {
      group.append(command('在此系列新建反应', () => create(target)));
      dropTarget(summary, target);
    }
    group.append(renderRecords(entries.filter(record => !record.archived || showArchived || record.id === snapshot!.head.activeId)
      .map(record => ({ record })), command));
    return group;
  }

  function render() {
    if (!snapshot) { toggle.disabled = true; panel.hidden = true; return; }
    const { head, records } = snapshot, canWrite = !actions.blocked();
    toggle.disabled = false;
    const visible = compact.matches ? localCompact() : !head.panel.hidden;
    const focused = panel.contains(document.activeElement);
    panel.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
    workspace.classList.toggle('projects-open', visible);
    workspace.style.setProperty('--project-width', head.panel.width + 'px');
    if (!visible) { if (focused) toggle.focus(); return; }
    const command = (label: string, fn: () => Promise<void> | void) => {
      const result = button(label, () => run(fn)); result.disabled = !canWrite; return result;
    };
    const focus = document.activeElement instanceof HTMLElement && panel.contains(document.activeElement)
      ? document.activeElement.dataset.panelFocus : undefined;
    panel.replaceChildren(node('h2', '项目与反应'), toolbar(
      command('新建反应', () => create({ projectId: DEFAULT_PROJECT, seriesId: null })),
      command('新建项目', () => editProject()),
      button('隐藏', () => { toggle.focus(); toggle.click(); }),
      button('计算工具', () => toolsButton.click()),
      button('化合物库', () => document.getElementById('btn-compound-library')?.click()),
      button('库存', () => document.getElementById('btn-manage-inventory')?.click()),
      button(showArchived ? '隐藏归档' : '已归档', () => { showArchived = !showArchived; render(); }),
    ));
    const tabs = [['projects', '项目列表'], ['search', '全局搜索'], ['recent', '最近使用'], ['favorites', '收藏反应'], ['templates', '反应模板']] as const;
    panel.append(toolbar(...tabs.map(([key, text]) => {
      const option = button(text, () => {
        if (key === 'search') run(searchView);
        else { view = key; render(); }
      });
      option.setAttribute('aria-pressed', String(view === key)); option.dataset.panelFocus = 'view:' + key;
      return option;
    })));
    const record = active();
    if (record) panel.append(toolbar(command('计划规模', plan), button('当前实验详情', () => run(() => experiment(record)))));
    if (selected.size) panel.append(toolbar(command('移动已选 ' + selected.size + ' 条', () => move(new Set(selected)))));
    if (!canWrite) panel.append(node('p', '本页只读，请在持有编辑锁的页面保存。'));
    const status = node('p', notice); status.setAttribute('role', 'status'); panel.append(status);
    const width = node('input'); width.type = 'range'; width.min = '176'; width.max = '380'; width.value = String(head.panel.width);
    width.disabled = !canWrite;
    width.dataset.panelFocus = 'panel-width';
    const label = node('label', '侧栏宽度'); label.append(width); panel.append(label);
    width.oninput = () => workspace.style.setProperty('--project-width', width.value + 'px');
    width.onchange = () => run(() => mutate(data => { data.head.panel.width = Number(width.value); }));
    if (view === 'templates') templateList(command);
    else if (view !== 'projects') searchList(command);
    else for (const [index, project] of head.projects.entries()) {
      if (project.archived && !showArchived) continue;
      const entries = records.filter(row => row.projectId === project.id);
      const routes = (head.routes ?? []).filter(route => route.projectId === project.id);
      const group = node('details');
      const summary = node('summary', project.name + ' · ' + entries.length + ' 条' + (project.archived ? ' · 已归档' : ''));
      setCollapsed(group, summary, 'project:' + project.id);
      summary.style.setProperty('border-inline-start', '3px solid ' + project.color);
      group.append(summary);
      const menu = node('details'); menu.append(node('summary', '项目操作'));
      const reorder = (offset: number) => mutate(data => {
        const i = data.head.projects.findIndex(item => item.id === project.id);
        const next = data.head.projects[i + offset];
        if (next) [data.head.projects[i], data.head.projects[i + offset]] = [next, data.head.projects[i]!];
      });
      const up = command('项目上移', () => reorder(-1)), down = command('项目下移', () => reorder(1));
      up.disabled ||= index === 0; down.disabled ||= index === head.projects.length - 1;
      menu.append(toolbar(command('编辑项目', () => editProject(project)), up, down,
        command('导出项目 Excel', () => excel({ projectId: project.id }))));
      if (project.id !== DEFAULT_PROJECT) menu.append(toolbar(
        command(project.archived ? '恢复项目' : '归档项目', () => mutate(data => {
          const item = data.head.projects.find(row => row.id === project.id)!; item.archived = !item.archived;
        })),
        command('删除项目', async () => {
          const nSeries = head.series.filter(series => series.projectId === project.id).length;
          if (window.confirm('将 ' + entries.length + ' 条反应及 ' + routes.length + ' 条路线迁移至默认项目，再删除此项目及 ' + nSeries + ' 个系列？')) {
            const migrate = (data: WorkspaceSnapshot) => removeProject(data, project.id);
            if (routes.length) await actions.changeRoutes(migrate);
            else await mutate(migrate);
          }
        }),
      ));
      group.append(menu);
      if (!project.archived) {
        const target = { projectId: project.id, seriesId: null };
        dropTarget(summary, target);
        group.append(toolbar(command('在此项目新建反应', () => create(target)), command('新建系列', () => editSeries(project))));
      }
      group.append(routeList(project, routes.filter(route => showArchived || !route.archived)));
      for (const series of head.series.filter(item => item.projectId === project.id)) {
        group.append(seriesGroup(project, series, entries.filter(record => record.seriesId === series.id), command));
      }
      group.append(renderRecords(entries.filter(record => record.seriesId === null && (showArchived || !record.archived || record.id === head.activeId))
        .map(record => ({ record })), command));
      panel.append(group);
    }
    if (focus) panel.querySelector<HTMLElement>('[data-panel-focus="' + CSS.escape(focus) + '"]')?.focus();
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
  return (next: WorkspaceSnapshot | null) => { snapshot = next; render(); };
}
