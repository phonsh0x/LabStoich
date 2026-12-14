import { reactionVolumeLabels } from '../calculator/reaction-concentration';
import { plannedReactionConcentration } from '../ui/plan-concentration';
import { recipeMethods, scaleRecipe } from './recipes';
import { yieldBasisIssue } from '../ui/yield-basis';
import { recordedYield, yieldBasisLabels } from './yield-record';
import { utils, writeFile, type WorkBook, type WorkSheet } from 'xlsx';
import { calculateWorkbench, densityFor } from '../ui/calculation';
import { experimentFields, experimentLabels, numericExperimentFields } from './experiment';
import { lastModified, type Project, type ReactionRecord, type WorkspaceSnapshot } from './workspace';

export interface ExportOptions { amount: 'plan' | 'actual' | 'both'; details: boolean }
type Cell = string | number | null;
type Selection = { projectId: string } | { reactionId: string };

function safeName(input: string, limit: number) {
  return input.normalize('NFKC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*\[\]]/g, '_').trim()
    .replace(/^[.']+|[.']+$/g, '').slice(0, limit).replace(/[\uD800-\uDBFF]$/, '').trim();
}

export function workbookFilename(name: string, now: Date, suffix: string): string {
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '');
  return 'LabStoich-' + (safeName(name, 64) || '反应') + '-' + stamp + '-' + suffix + '.xlsx';
}

function sheet(rows: readonly Cell[][], widths: number[], header: number): WorkSheet {
  const ws = utils.aoa_to_sheet(rows as Cell[][]);
  ws['!cols'] = widths.map(wch => ({ wch }));
  ws['!rows'] = Array.from({ length: header + 1 }, (_, index) => index === header ? { hpt: 28 } : {});
  for (const entry of Object.values(ws)) if (entry?.t === 'n') entry.z = '0.##########';
  if (rows[header]?.length) ws['!autofilter'] = {
    ref: utils.encode_range({ s: { c: 0, r: header }, e: { c: rows[header]!.length - 1, r: rows.length - 1 } }),
  };
  return ws;
}

function reactionSheet(record: ReactionRecord, project: Project, seriesName: string, options: ExportOptions): WorkSheet {
  const { draft, experiment } = record;
  const planned = options.amount !== 'actual', actual = options.amount !== 'plan';
  const scale = draft.plan?.baseline;
  const baseline = draft.reagents.find(row => row.id === draft.baselineReagentId);
  const calculations = calculateWorkbench(draft.reagents, draft.baselineReagentId, undefined, draft.plan);
  const base = baseline ? calculations.get(baseline.id) : undefined;
  const metadata: Cell[][] = [
    ['反应记录', draft.reactionName], ['项目', project.name, '简称', project.short], ['系列', seriesName],
    ['实验日期', experiment.date ?? null, '状态', experiment.status ?? '草稿'],
    ['创建时间', record.createdAt, '最近修改', lastModified(record)],
    ['基准行', baseline?.name || null, '投料口径', baseline ? baseline.mode === 'mass' ? '质量' : '体积' : null],
  ];
  if (planned) metadata.push(['基准计划输入', scale?.value ?? null, '单位', scale?.unit === 'uL' ? 'µL' : scale?.unit ?? null,
    '基准计划有效量（mmol）', base?.mmol ?? null]);
  if (actual) metadata.push(['基准实际有效量（mmol）', base?.actualMmol ?? null]);
  if (planned && draft.plan?.concentration) {
    const target = draft.plan.concentration;
    metadata.push(['反应浓度计划', reactionVolumeLabels[target.basis], target.value, target.kind === 'molar' ? 'mol/L' : 'mL',
      '参考行', draft.reagents.find(row => row.id === target.referenceRowId)?.name || target.referenceRowId]);
    try {
      const result = plannedReactionConcentration(draft.reagents, draft.baselineReagentId, draft.plan, target);
      metadata.push(['计划反应浓度（mol/L）', result.molar, reactionVolumeLabels[target.basis] + '（mL）', result.volumeMl]);
      if (target.liquidRowIds !== null) metadata.push(['体积可加近似', '所选液体投料总量（mL）', result.liquidMl, '补充溶剂（mL）', result.supplementMl]);
      if (result.tooSmall || result.missing.length) metadata.push(['补加溶剂待确认', result.tooSmall ? '目标体积小于已知液体投料体积' : result.missing.join('、')]);
    } catch (error) { metadata.push(['反应浓度待确认', error instanceof Error ? error.message : String(error)]); }
  }
  if (options.details) {
    for (const key of experimentFields) {
      const value = experiment[key];
      if (key !== 'date' && value !== undefined) metadata.push([experimentLabels[key], numericExperimentFields.has(key) ? Number(value) : value]);
    }
    for (const use of experiment.recipeUses ?? []) {
      metadata.push(['关联配方快照', use.recipe.name, use.target, use.recipe.basis.unit, use.recipe.source || null, use.associatedAt],
        ['配制备注', use.recipe.notes]);
      try {
        for (const component of scaleRecipe(use.recipe, use.target)) metadata.push(['配方组分', component.name, component.scaled,
          component.unit, recipeMethods[component.method]]);
      } catch (error) { metadata.push(['配方规模待确认', error instanceof Error ? error.message : String(error)]); }
    }
    const setup = experiment.yieldSetup;
    const issue = setup && yieldBasisIssue(record, setup);
    if (issue) {
      metadata.push(['自动产率待确认', issue]);
    } else if (setup) {
      metadata.push(['自动产率依据', yieldBasisLabels[setup.basis], '产物系数', setup.productCoefficient, '产物来源', setup.productSource]);
      for (const r of setup.reactants) metadata.push(['计量原料', r.name || r.rowId, r.effectiveMmol, 'mmol', r.coefficient, r.calculationBasis]);
      try {
        const result = recordedYield(experiment);
        metadata.push(['理论产物（mmol）', result.theoreticalMmol, '理论产物（mg）', result.theoreticalMassMg],
          ['自动分离产率（%）', result.rawPercent, '纯度校正产率（%）', result.correctedPercent]);
      } catch (error) { metadata.push(['自动产率待确认', error instanceof Error ? error.message : String(error)]); }
    }
  }
  const header = ['试剂名称', 'CAS', '平均摩尔质量（g/mol）', '当量', '计量口径', '密度（g/mL）', '温度（°C）', '密度适用条件',
    '纯度（%）', '纯度类型', '备注'];
  if (planned) header.push('计划有效量（mmol）', '计划质量（mg）', '计划体积（µL）', '计划口径');
  if (actual) header.push('实际有效量（mmol）', '实际质量（mg）', '实际体积（µL）');
  const hasSolutions = draft.reagents.some(row => row.solution);
  if (hasSolutions) header.push('瓶签浓度', '瓶签单位', '商品溶液密度（g/mL）', '瓶签或批次依据', '计划有效溶质（mg）');
  const body = draft.reagents.map(row => {
    const result = calculations.get(row.id);
    const quantity: Cell[] = [row.name || null, row.cas || null, row.mw, row.eq, (row.solution ? '溶液' : '') + (row.mode === 'mass' ? '质量' : '体积'),
      row.solution ? null : densityFor(row).value, row.temp ?? row.compoundReference?.density?.temperatureC ?? null, row.compoundReference?.density?.condition ?? null,
      row.purity, ({ unknown: '待确认', 'mass-percent': '质量百分数', 'hplc-area-percent': 'HPLC 面积百分数', 'assay-percent': '含量百分数' })[row.purityKind],
      row.note || null];
    if (planned) quantity.push(result?.mmol ?? null, result?.massMg ?? null, result?.volumeUL ?? null,
      row.id === baseline?.id ? '基准' : draft.plan?.fixed.some(fixed => fixed.rowId === row.id) ? '固定用量' : '按当量');
    if (actual) quantity.push(result?.actualMmol ?? null, row.actualMassMg, row.actualVolumeUL);
    if (hasSolutions) quantity.push(row.solution?.concentration ?? null, row.solution?.unit ?? null, row.solution?.density ?? null,
      row.solution?.source ?? null, planned && row.solution ? result?.theoreticalMassMg ?? null : null);
    return quantity;
  });
  return sheet([...metadata, [], header, ...body], [31, 19, 24, 20, 19, 24, 15, 30, ...header.slice(8).map(() => 21)], metadata.length + 1);
}

export function createWorkbook(workspace: WorkspaceSnapshot, selection: Selection, options: ExportOptions): { workbook: WorkBook; name: string } {
  const recordId = 'reactionId' in selection ? selection.reactionId : undefined;
  const single = recordId ? workspace.records.find(row => row.id === recordId) : undefined;
  const projectId = 'projectId' in selection ? selection.projectId : single?.projectId;
  const project = workspace.head.projects.find(item => item.id === projectId);
  if (!project || recordId && !single) throw new Error('找不到待导出的项目或反应');
  const records = single ? [single] : workspace.records.filter(row => row.projectId === projectId);
  const workbook = utils.book_new();
  const seriesNames = new Map(workspace.head.series.map(item => [item.id, item.name]));
  const named = records.map((record, i) => ({
    record, series: seriesNames.get(record.seriesId ?? '') ?? '',
    tab: String(i + 1) + ' ' + (safeName(record.draft.reactionName, 30 - String(i + 1).length) || '反应'),
  }));
  if (!single) {
    const overview: Cell[][] = [['项目总览', project.name], ['简称', project.short], ['描述', project.description],
      ['备注', project.notes], ['反应总数', records.length], [], ['反应名称', '系列', '实验日期', '创建时间', '修改时间', '归档状态', '工作表']];
    overview.push(...named.map(({ record, series, tab }) => [
      record.draft.reactionName, series, record.experiment.date ?? null, record.createdAt, lastModified(record),
      record.archived ? '已归档' : '使用中', tab,
    ]));
    utils.book_append_sheet(workbook, sheet(overview, [34, 24, 24, 32, 32, 18, 36], 6), '项目总览');
  }
  for (const { record, series, tab } of named) utils.book_append_sheet(workbook, reactionSheet(record, project, series, options), tab);
  return { workbook, name: single?.draft.reactionName ?? project.name };
}

export function downloadWorkbook(workspace: WorkspaceSnapshot, selection: Selection, options: ExportOptions): void {
  const { workbook, name } = createWorkbook(workspace, selection, options);
  writeFile(workbook, workbookFilename(name, new Date(), crypto.randomUUID().slice(0, 8)), { bookType: 'xlsx', compression: true });
}

export function downloadTable(name: string, rows: Cell[][], header = 0): void {
  const workbook = utils.book_new();
  const widths = (rows[header] ?? []).map(() => 24);
  utils.book_append_sheet(workbook, sheet(rows, widths, header), safeName(name, 31) || '结果');
  writeFile(workbook, workbookFilename(name, new Date(), crypto.randomUUID().slice(0, 8)), { bookType: 'xlsx', compression: true });
}
