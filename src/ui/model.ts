import { calculateWorkbench } from './calculation';
import type { CommercialSolution } from '../calculator/commercial-solution';
import { quantity, ratio } from '../calculator/quantities';
import type { CalculationRowInput, UiPurityKind, UiDensitySelection } from './calculation';
import type { ReactionPlan } from '../history/reaction-plan';
/**
 * 投料工作台的界面状态模型（演示原型）。
 *
 * 约束（见 docs/UI_SPEC.md / docs/DATA_MODEL.md）：
 * - 列必须使用稳定的 columnId，不得用 nth-child 绑定字段。
 * - 隐藏列只影响渲染，不删除任何试剂数据。
 * - INT-001由calculation.ts调用正式核心；本文件仅维护编辑与布局状态。
 */

export type ColumnId =
  | 'name'
  | 'cas'
  | 'mw'
  | 'eq'
  | 'mmol'
  | 'dose'
  | 'mode'
  | 'purity'
  | 'density'
  | 'temp'
  | 'bottle'
  | 'note';

export type PresetId = 'standard' | 'liquid' | 'solution' | 'custom';

export type DoseMode = 'mass' | 'volume';

export interface ColumnDef {
  readonly id: ColumnId;
  readonly label: string;
  readonly hint: string;
  readonly align: 'left' | 'right';
  readonly width: number;
  readonly minWidth: number;
}

export const COLUMNS: readonly ColumnDef[] = [
  { id: 'name', label: '试剂名称', hint: '', align: 'left', width: 232, minWidth: 120 },
  { id: 'cas', label: 'CAS', hint: '', align: 'left', width: 118, minWidth: 90 },
  { id: 'mw', label: '摩尔质量', hint: 'g/mol', align: 'right', width: 116, minWidth: 92 },
  { id: 'eq', label: 'eq', hint: '当量', align: 'right', width: 92, minWidth: 64 },
  { id: 'mmol', label: '物质的量', hint: 'mmol', align: 'right', width: 132, minWidth: 100 },
  { id: 'dose', label: '投料结果', hint: '质量 / 体积', align: 'right', width: 168, minWidth: 120 },
  { id: 'mode', label: '计量模式', hint: '逐行', align: 'left', width: 96, minWidth: 80 },
  { id: 'purity', label: '纯度', hint: '%', align: 'right', width: 92, minWidth: 72 },
  { id: 'density', label: '密度 (g/mL)', hint: '', align: 'right', width: 128, minWidth: 112 },
  { id: 'temp', label: '温度', hint: '°C·仅记录，未修正', align: 'right', width: 92, minWidth: 72 },
  { id: 'bottle', label: '瓶号', hint: '', align: 'left', width: 120, minWidth: 84 },
  { id: 'note', label: '备注', hint: '', align: 'left', width: 200, minWidth: 120 },
];

const COLUMN_INDEX = new Map<ColumnId, ColumnDef>();
for (const def of COLUMNS) COLUMN_INDEX.set(def.id, def);

export function column(id: ColumnId): ColumnDef {
  const def = COLUMN_INDEX.get(id);
  if (!def) throw new Error(`未知列：${id}`);
  return def;
}

export function isColumnId(value: string): value is ColumnId {
  return COLUMN_INDEX.has(value as ColumnId);
}

/** 默认顺序遵循 UI_SPEC 的默认列：名称、eq、MW、mmol、投料结果，其余按需显示。 */
const DEFAULT_ORDER: readonly ColumnId[] = [
  'name',
  'eq',
  'mw',
  'mmol',
  'dose',
  'mode',
  'purity',
  'density',
  'temp',
  'bottle',
  'note',
  'cas',
];

export interface PresetDef {
  readonly id: Exclude<PresetId, 'custom'>;
  readonly label: string;
  readonly visible: readonly ColumnId[];
}

export const PRESETS: readonly PresetDef[] = [
  { id: 'standard', label: '精简列', visible: ['name', 'eq', 'mw', 'mmol', 'dose'] },
  { id: 'liquid', label: '显示密度', visible: ['name', 'eq', 'mw', 'density', 'mmol', 'mode', 'dose'] },
  {
    id: 'solution',
    label: '显示密度和纯度',
    visible: ['name', 'eq', 'mw', 'purity', 'density', 'mmol', 'mode', 'dose'],
  },
];

const PRESET_IDS: readonly PresetId[] = ['standard', 'liquid', 'solution', 'custom'];

export function isPresetId(value: string): value is PresetId {
  return (PRESET_IDS as readonly string[]).includes(value);
}

export interface LayoutState {
  preset: PresetId;
  order: ColumnId[];
  visible: Record<ColumnId, boolean>;
  width: Record<ColumnId, number>;
}

function buildRecord<T>(make: (def: ColumnDef) => T): Record<ColumnId, T> {
  const out = {} as Record<ColumnId, T>;
  for (const def of COLUMNS) out[def.id] = make(def);
  return out;
}

export function defaultLayout(): LayoutState {
  return {
    preset: 'standard',
    order: [...DEFAULT_ORDER],
    visible: buildRecord((def) => PRESETS[0]?.visible.includes(def.id) ?? false),
    width: buildRecord((def) => def.width),
  };
}

export const LAYOUT_STORAGE_KEY = 'labstoich.dsh.ui.layout.v1';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLayout(): LayoutState {
  const fallback = defaultLayout();
  let raw: string | null = null;
  try {
    raw = window.localStorage.getItem(LAYOUT_STORAGE_KEY);
  } catch {
    return fallback;
  }
  if (!raw) return fallback;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return fallback;
  }
  if (!isRecord(parsed) || parsed['version'] !== 1) return fallback;

  const presetRaw = parsed['preset'];
  const preset: PresetId = typeof presetRaw === 'string' && isPresetId(presetRaw) ? presetRaw : 'standard';

  const orderRaw = parsed['order'];
  const order: ColumnId[] = [];
  if (Array.isArray(orderRaw)) {
    for (const item of orderRaw) {
      if (typeof item === 'string' && isColumnId(item) && !order.includes(item)) order.push(item);
    }
  }
  for (const id of DEFAULT_ORDER) if (!order.includes(id)) order.push(id);

  const visibleRaw = parsed['visible'];
  const widthRaw = parsed['width'];
  const visible = buildRecord((def) => {
    const stored = isRecord(visibleRaw) ? visibleRaw[def.id] : undefined;
    return typeof stored === 'boolean' ? stored : fallback.visible[def.id];
  });
  const width = buildRecord((def) => {
    const stored = isRecord(widthRaw) ? widthRaw[def.id] : undefined;
    return typeof stored === 'number' && Number.isFinite(stored)
      ? Math.max(def.minWidth, Math.min(720, Math.round(stored)))
      : def.width;
  });

  if (!Object.values(visible).some(Boolean)) return fallback;
  return { preset, order, visible, width };
}

let layoutWritable = false;
export function setLayoutWritable(writable: boolean): void { layoutWritable = writable; }

function persistLayout(): void {
  if (!layoutWritable) return;
  try {
    window.localStorage.setItem(
      LAYOUT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        preset: state.layout.preset,
        order: state.layout.order,
        visible: state.layout.visible,
        width: state.layout.width,
      }),
    );
  } catch {
    /* localStorage 不可用时保持内存状态。 */
  }
}

export interface RowCompoundReference {
  readonly id: string;
  readonly source: string;
  readonly density?: { readonly source: string; readonly temperatureC: number; readonly condition: string };
}

export interface ReagentRow extends CalculationRowInput {
  compoundReference?: RowCompoundReference;
  solution?: CommercialSolution;
  formulaSnapshot?: { formula: string; source: string };
  purityKind: UiPurityKind;
  densitySelection: UiDensitySelection;
  rawInputs: Record<string, string>;
  id: string;
  name: string;
  cas: string;
  mw: number | null;
  eq: number | null;
  purity: number | null;
  density: number | null;
  temp: number | null;
  mode: DoseMode;
  actualMassMg: number | null;
  actualVolumeUL: number | null;
  bottle: string;
  note: string;
}

export interface RowInit {
  inventoryItemId?: string | null;
  purityKind?: UiPurityKind;
  densitySelection?: UiDensitySelection;
  name?: string;
  cas?: string;
  mw?: number | null;
  eq?: number | null;
  purity?: number | null;
  density?: number | null;
  temp?: number | null;
  mode?: DoseMode;
  actualMassMg?: number | null;
  actualVolumeUL?: number | null;
  bottle?: string;
  note?: string;
}

let sequence = 0;

function nextRowId(): string {
  sequence += 1;
  return `r${sequence}`;
}

function makeRow(init: RowInit): ReagentRow {
  return {
    id: nextRowId(),
    inventoryItemId: init.inventoryItemId ?? null,
    purityKind: init.purityKind ?? 'unknown',
    densitySelection: init.densitySelection ?? { kind: 'manual' },
    rawInputs: {},
    name: init.name ?? '',
    cas: init.cas ?? '',
    mw: init.mw ?? null,
    eq: init.eq ?? null,
    purity: init.purity ?? null,
    density: init.density ?? null,
    temp: init.temp ?? null,
    mode: init.mode ?? 'mass',
    actualMassMg: init.actualMassMg ?? null,
    actualVolumeUL: init.actualVolumeUL ?? null,
    bottle: init.bottle ?? '',
    note: init.note ?? '',
  };
}

export const blankReactionRow = () => makeRow({ eq: 1 });

/** 全部为虚构演示数据，不含任何真实库存或实验记录。 */
function seedRows(): ReagentRow[] {
  return [
    makeRow({
      name: '示例试剂 A',
      mw: 122.12,
      eq: 1,
      purity: 100, purityKind: 'mass-percent',
      actualMassMg: 244.24,
      bottle: '演示-01',
      note: '基准行：演示实际称量',
    }),
    makeRow({ name: '示例试剂 B', mw: 98.08, eq: 1.05, purity: 100, purityKind: 'mass-percent', bottle: '演示-02' }),
    makeRow({
      name: '示例溶剂 C',
      purity: 100, purityKind: 'mass-percent',
      mw: 46.07,
      eq: 3,
      density: 0.789,
      mode: 'volume',
      bottle: '演示-03',
      note: '体积模式：演示密度',
    }),
    makeRow({ name: '示例试剂 D', mw: null, eq: 1, bottle: '演示-04', note: '演示：缺少摩尔质量' }),
    makeRow({
      name: '示例试剂 E',
      purity: 100, purityKind: 'mass-percent',
      mw: 180.16,
      eq: 0.5,
      mode: 'volume',
      bottle: '演示-05',
      note: '演示：体积模式缺少密度',
    }),
  ];
}

export interface DeletedRow {
  readonly row: ReagentRow;
  readonly index: number;
  readonly wasBaseline: boolean;
  readonly plan: ReactionPlan | null;
}

export interface UiState {
  plan: ReactionPlan | null;
  baseReagentId: string | null;
  rows: ReagentRow[];
  layout: LayoutState;
  autoUnit: boolean;
  reactionName: string;
  message: string;
  /** 最近一次删除的行，用于状态栏撤销；结构变化后仍保留直到下一次删除。 */
  lastDeleted: DeletedRow | null;
}

const initialRows = seedRows();
export const state: UiState = {
  plan: null,
  baseReagentId: initialRows[0]?.id ?? null,
  rows: initialRows,
  layout: readLayout(),
  autoUnit: true,
  reactionName: '未命名反应 · 演示',
  message: '正式计算核心已接入；示例为虚构数据，密度/纯度须确认来源和指标。',
  lastDeleted: null,
};

export type ChangeKind = 'structure' | 'layout' | 'units' | 'value' | 'status';

export interface Change {
  readonly kind: ChangeKind;
  readonly rowId: string | null;
}

const listeners = new Set<(change: Change) => void>();

export function subscribe(listener: (change: Change) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function emit(kind: ChangeKind, rowId: string | null = null): void {
  const change: Change = { kind, rowId };
  for (const listener of listeners) listener(change);
}

export function setMessage(text: string): void {
  state.message = text;
  emit('status');
}

export function setReactionName(name: string): void {
  state.reactionName = name;
  emit('value');
}

/** 持久化恢复只替换输入；结果由已挂载工作台重新调用核心产生。 */
export function restoreReaction(name: string, rows: readonly ReagentRow[], baseline: string | null, plan: ReactionPlan | null = null): void {
  state.reactionName = name;
  state.rows = structuredClone([...rows]);
  state.baseReagentId = baseline;
  state.plan = structuredClone(plan);
  state.lastDeleted = null;
  emit('structure');
}

export function setReactionPlan(plan: ReactionPlan | null): void {
  state.plan = plan;
  emit('structure');
}

export function restoreLayout(layout: LayoutState): void {
  state.layout = structuredClone(layout);
  emit('layout');
}
export function reloadLayoutFromStorage(): void { restoreLayout(readLayout()); }

export function findRow(rowId: string): ReagentRow | undefined {
  return state.rows.find((row) => row.id === rowId);
}

export function addRow(init: RowInit = {}): ReagentRow {
  const row = makeRow(init);
  // 刷新后计数器从演示行重新开始，待撤销行仍持有原计划和浓度引用。
  while (findRow(row.id) || row.id === state.lastDeleted?.row.id) row.id = nextRowId();
  state.rows.push(row);
  emit('structure');
  return row;
}

export function deleteRow(rowId: string): void {
  if (state.rows.length <= 1) {
    setMessage('至少保留一行试剂。');
    return;
  }
  const index = state.rows.findIndex((row) => row.id === rowId);
  if (index < 0) return;
  const [removed] = state.rows.splice(index, 1);
  if (removed) {
    const wasBaseline = removed.id === state.baseReagentId;
    state.lastDeleted = { row: removed, index, wasBaseline, plan: state.plan };
    if (state.plan) {
      const { concentration, ...plan } = state.plan;
      const affected = concentration?.referenceRowId === rowId || concentration?.liquidRowIds?.includes(rowId);
      state.plan = { baseline: wasBaseline ? null : plan.baseline, fixed: plan.fixed.filter(item => item.rowId !== rowId),
        ...(concentration && !affected ? { concentration } : {}) };
    }
    if (wasBaseline) state.baseReagentId = null;
  }
  emit('structure');
  const name = removed?.name.trim();
  setMessage(name ? `已删除「${name}」。` : `已删除第 ${index + 1} 行。`);
}

/** 还原最近一次删除的行；没有可撤销内容时返回 false。 */
export function undoDelete(): boolean {
  const deleted = state.lastDeleted;
  if (!deleted) return false;
  if (findRow(deleted.row.id)) {
    setMessage('无法撤销，原试剂行编号已被占用。请先核对当前表格。');
    return false;
  }
  const at = Math.min(deleted.index, state.rows.length);
  state.rows.splice(at, 0, deleted.row);
  if (deleted.wasBaseline && state.baseReagentId === null) state.baseReagentId = deleted.row.id;
  if (deleted.plan) {
    const fixed = deleted.plan.fixed.find(item => item.rowId === deleted.row.id);
    if (fixed && state.baseReagentId !== deleted.row.id) state.plan = { ...state.plan, baseline: state.plan?.baseline ?? null,
      fixed: [...(state.plan?.fixed ?? []), fixed] };
    if (deleted.wasBaseline && state.baseReagentId === deleted.row.id && !state.plan?.baseline) {
      state.plan = { ...state.plan, baseline: deleted.plan.baseline, fixed: state.plan?.fixed ?? [] };
    }
  }
  const concentration = deleted.plan?.concentration;
  if (concentration && !state.plan?.concentration && findRow(concentration.referenceRowId)
    && (concentration.liquidRowIds ?? []).every(id => findRow(id))) {
    state.plan = { baseline: null, fixed: [], ...state.plan, concentration };
  }
  state.lastDeleted = null;
  emit('structure');
  const name = deleted.row.name.trim();
  setMessage(name ? `已恢复「${name}」。` : `已恢复第 ${at + 1} 行。`);
  return true;
}

export function updateRow(rowId: string, patch: Partial<ReagentRow>): void {
  const row = findRow(rowId);
  if (!row) return;
  if (row.compoundReference && !Object.hasOwn(patch, 'compoundReference')) {
    const identityChanged = (['name', 'cas', 'mw'] as const).some(key => patch[key] !== undefined && patch[key] !== row[key])
      || patch.rawInputs?.mw !== undefined && patch.rawInputs.mw !== row.rawInputs.mw;
    const densityChanged = patch.density !== undefined || patch.rawInputs?.density !== undefined && patch.rawInputs.density !== row.rawInputs.density;
    const temperatureChanged = patch.temp !== undefined && patch.temp !== row.compoundReference.density?.temperatureC;
    if (row.compoundReference.density && (identityChanged || densityChanged || temperatureChanged)) {
      const { density: _, ...reference } = row.compoundReference;
      row.compoundReference = reference;
      if (!densityChanged) {
        const { density: _raw, ...rawInputs } = patch.rawInputs ?? row.rawInputs;
        patch = { ...patch, density: null, rawInputs };
      }
    }
    if (identityChanged) delete row.compoundReference;
  }
  if (!Object.hasOwn(patch, 'inventoryItemId') && ((patch.name !== undefined && patch.name !== row.name) || (patch.cas !== undefined && patch.cas !== row.cas) || (patch.bottle !== undefined && patch.bottle !== row.bottle))) patch = { ...patch, inventoryItemId: null };
  if (!patch.formulaSnapshot && (['name', 'cas', 'mw'] as const).some(key => patch[key] !== undefined && patch[key] !== row[key])) {
    delete row.formulaSnapshot;
  }
  Object.assign(row, patch);
  emit(patch.densitySelection || patch.compoundReference ? 'structure' : 'value', rowId);
}

export function setCommercialSolution(rowId: string, spec: CommercialSolution | undefined, mode: DoseMode, targetMmol?: number): void {
  const row = findRow(rowId);
  if (!row) throw new Error('试剂行已删除');
  let eq = row.eq;
  if (targetMmol !== undefined) {
    if (row.id === state.baseReagentId) {
      state.plan = { ...state.plan, baseline: { unit: 'mmol', value: targetMmol }, fixed: state.plan?.fixed ?? [] };
    } else {
      const base = findRow(state.baseReagentId ?? '');
      const result = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan).get(base?.id ?? '');
      eq = ratio([targetMmol, quantity(base?.eq, '基准当量')], [quantity(result?.mmol, '基准有效量')]);
      if (state.plan?.fixed.some(item => item.rowId === rowId)) {
        state.plan = { ...state.plan, fixed: state.plan.fixed.filter(item => item.rowId !== rowId) };
      }
    }
  }
  if (spec) row.solution = structuredClone(spec);
  else delete row.solution;
  row.mode = mode;
  if (eq !== row.eq) { row.eq = eq; row.rawInputs.eq = String(eq); }
  emit('structure');
}

export function setMode(rowId: string, mode: DoseMode): void {
  const row = findRow(rowId);
  if (!row || row.mode === mode) return;
  row.mode = mode;
  emit('structure');
  const index = state.rows.findIndex((item) => item.id === rowId);
  setMessage(`第 ${index + 1} 行切换为${mode === 'mass' ? '质量' : '体积'}模式。`);
}

export function setAutoUnit(auto: boolean): void {
  state.autoUnit = auto;
  emit('units');
  setMessage(`单位自动换算已${auto ? '开启' : '关闭'}。`);
}

export function toggleColumn(id: ColumnId): void {
  const next = !state.layout.visible[id];
  if (!next && state.layout.order.filter((item) => state.layout.visible[item]).length <= 1) {
    setMessage('至少保留一列可见列。');
    return;
  }
  state.layout.visible[id] = next;
  state.layout.preset = 'custom';
  persistLayout();
  emit('layout');
  setMessage(`${next ? '显示' : '隐藏'}「${column(id).label}」列${next ? '。' : '，数据仍保留在行内。'}`);
}

export function moveColumn(movedId: ColumnId, targetId: ColumnId, place: 'before' | 'after'): void {
  if (movedId === targetId) return;
  const order = state.layout.order;
  const from = order.indexOf(movedId);
  if (from < 0) return;
  order.splice(from, 1);
  const targetIndex = order.indexOf(targetId);
  if (targetIndex < 0) {
    order.splice(from, 0, movedId);
    return;
  }
  order.splice(place === 'before' ? targetIndex : targetIndex + 1, 0, movedId);
  state.layout.preset = 'custom';
  persistLayout();
  emit('layout');
  setMessage(`「${column(movedId).label}」已移动到「${column(targetId).label}」${place === 'before' ? '之前' : '之后'}。`);
}

export function saveWidth(id: ColumnId, width: number): void {
  const def = column(id);
  state.layout.width[id] = Math.max(def.minWidth, Math.min(720, Math.round(width)));
  persistLayout();
  emit('status');
}

export function resetColumnWidth(id: ColumnId): void {
  state.layout.width[id] = column(id).width;
  persistLayout();
  emit('layout');
  setMessage(`「${column(id).label}」列宽已恢复默认 ${column(id).width}px。`);
}

export function resetAllWidths(): void {
  for (const def of COLUMNS) state.layout.width[def.id] = def.width;
  persistLayout();
  emit('layout');
  setMessage('全部列宽已恢复默认。');
}

export function applyPreset(preset: PresetId): void {
  if (!isPresetId(preset)) return;
  state.layout.preset = preset;
  if (preset !== 'custom') {
    const def = PRESETS.find((item) => item.id === preset);
    if (def) {
      for (const col of COLUMNS) state.layout.visible[col.id] = def.visible.includes(col.id);
      // 预设同时决定可见列的排列顺序；被隐藏的列按原有相对顺序排在后面，取消隐藏后仍可找回。
      const presetOrder = def.visible.filter((id): id is ColumnId => isColumnId(id));
      const rest = state.layout.order.filter((id) => !presetOrder.includes(id));
      state.layout.order = [...presetOrder, ...rest];
    }
  }
  persistLayout();
  emit('layout');
  const label = preset === 'custom' ? '自定义' : (PRESETS.find((item) => item.id === preset)?.label ?? preset);
  setMessage(`已应用布局预设：${label}。`);
}

export function resetLayout(): void {
  state.layout = defaultLayout();
  persistLayout();
  emit('layout');
  setMessage('已恢复默认列组合、列宽与排序。');
}

/** 切换基准不复制或改写任何实际称量/体积记录。 */
export function setBaseline(rowId: string): void {
  if (!findRow(rowId)) return;
  if (state.baseReagentId !== rowId && state.plan) {
    state.plan = { ...state.plan, baseline: null, fixed: state.plan.fixed.filter(item => item.rowId !== rowId) };
  }
  state.baseReagentId = rowId;
  emit('structure');
  setMessage('已切换基准；请核对该行独立的实际投料输入。');
}
