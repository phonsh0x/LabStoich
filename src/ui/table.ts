/**
 * 投料表格渲染与交互：单元格编辑、逐行质量/体积模式、列显示隐藏后的稳定渲染、
 * 表头拖动排序、列宽拖动、键盘替代操作。
 *
 * 只做展示与交互；计划量来自calculation.ts对正式核心的适配。
 */

import {
  column,
  deleteRow,
  findRow,
  isColumnId,
  moveColumn,
  resetColumnWidth,
  saveWidth,
  setMessage,
  setBaseline,
  state,
  updateRow,
} from './model';
import type { ColumnId, ReagentRow } from './model';
import { calculateWorkbench, densityFor } from './calculation';
import type { RowCalculation, UiPurityKind } from './calculation';
import { amountQuantity, isBlank, massQuantity, parseNumber, purityAssumptionText, quantityText, unspecifiedPurityLabel, volumeQuantity } from './format';
import type { Quantity } from './format';
import { selectRow, selectedRowId } from './selection';
import { closeDoseMenu, doseTrigger, toggleDoseMenu, type DoseControls } from './dose-menu';
import { regulationText } from '../catalog/regulation';

// 自定义布局允许同时隐藏模式和结果列。此时在行末给入口保留独立空间。
function actionWidth(): number {
  return state.layout.visible.mode || state.layout.visible.dose ? 44 : 88;
}

const NUMERIC_FIELDS = new Set(['mw', 'eq', 'purity', 'density', 'temp', 'actual']);

export interface TableRefs extends DoseControls {
  readonly host: HTMLElement;
  readonly wrap: HTMLElement;
  readonly dropLine: HTMLElement;
  readonly onOpenActualInput?: (rowId: string) => void;
}

interface RowContext {
  readonly row: ReagentRow;
  readonly index: number;
  readonly baseline: boolean;
  readonly result: RowCalculation;
}

interface DragState {
  readonly id: ColumnId;
  readonly startX: number;
  readonly pointerId: number;
  active: boolean;
}

interface ResizeState {
  readonly id: ColumnId;
  readonly startX: number;
  readonly startWidth: number;
  readonly pointerId: number;
  width: number;
}

let refs: TableRefs | null = null;
let drag: DragState | null = null;
let resize: ResizeState | null = null;
let dropTarget: { id: ColumnId; place: 'before' | 'after' } | null = null;

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

function numberValue(value: number | null): string {
  return value === null ? '' : String(value);
}

function visibleColumns(): ColumnId[] {
  return state.layout.order.filter((id) => state.layout.visible[id]);
}

function captureFocus(): string | null {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !refs?.host.contains(active)) return null;
  const holder = active.closest<HTMLElement>('[data-focus]') ?? active;
  return holder.dataset['focus'] ?? null;
}

function restoreFocus(key: string | null): void {
  if (!key || !refs) return;
  const target = refs.host.querySelector<HTMLElement>(`[data-focus="${key}"]`);
  target?.focus({ preventScroll: true });
}

function headerFor(id: ColumnId): HTMLElement | null {
  return refs?.host.querySelector<HTMLElement>(`th[data-col="${id}"]`) ?? null;
}

// table-host 是滚动区内的普通块，其宽度已扣除垂直滚动条。
function availableTableWidth(): number {
  return Math.floor(refs?.host.getBoundingClientRect().width ?? 0);
}

function updateTableMinWidth(): void {
  const table = refs?.host.querySelector<HTMLTableElement>('table.dose-table');
  if (!table) return;
  let total = actionWidth();
  for (const col of table.querySelectorAll<HTMLTableColElement>('col[data-col]')) {
    const width = Number.parseFloat(col.style.width);
    if (Number.isFinite(width)) total += width;
  }
  table.style.minWidth = `${total}px`;
  table.style.width = `${Math.max(total, availableTableWidth())}px`;
}

function applyColumnWidth(id: ColumnId, width: number): void {
  const col = refs?.host.querySelector<HTMLTableColElement>(`col[data-col="${id}"]`);
  if (col) col.style.width = `${width}px`;
  updateTableMinWidth();
}

function clearDropMarks(): void {
  if (!refs) return;
  for (const th of refs.host.querySelectorAll<HTMLElement>('th.th--drop-before, th.th--drop-after')) {
    th.classList.remove('th--drop-before', 'th--drop-after');
  }
}

function clearDropTarget(): void {
  clearDropMarks();
  dropTarget = null;
  if (refs) refs.dropLine.hidden = true;
}

function finishDrag(): void {
  document.body.classList.remove('is-dragging-column');
  if (drag && refs) headerFor(drag.id)?.classList.remove('th--dragging');
  drag = null;
  clearDropTarget();
}

function finishResize(): void {
  document.body.classList.remove('is-resizing');
  resize = null;
}

/** 在指针位置找到最近的可插入列，并更新蓝色插入线。 */
function updateDropTarget(clientX: number): void {
  if (!refs) return;
  const headers = Array.from(refs.host.querySelectorAll<HTMLElement>('th[data-col]'));
  if (headers.length === 0) return;

  let target: HTMLElement | null = null;
  let place: 'before' | 'after' = 'before';
  for (const th of headers) {
    const rect = th.getBoundingClientRect();
    if (clientX >= rect.left && clientX <= rect.right) {
      target = th;
      place = clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      break;
    }
  }
  if (!target) {
    let nearest: HTMLElement | null = null;
    let nearestDistance = Number.POSITIVE_INFINITY;
    for (const th of headers) {
      const rect = th.getBoundingClientRect();
      const distance = Math.abs(clientX - (rect.left + rect.width / 2));
      if (distance < nearestDistance) {
        nearestDistance = distance;
        nearest = th;
      }
    }
    if (!nearest) return;
    target = nearest;
    const rect = nearest.getBoundingClientRect();
    place = clientX < rect.left + rect.width / 2 ? 'before' : 'after';
  }

  const id = target.dataset['col'];
  if (!id || !isColumnId(id)) return;
  if (drag && id === drag.id) {
    clearDropTarget();
    return;
  }

  dropTarget = { id, place };
  clearDropMarks();
  target.classList.add(place === 'before' ? 'th--drop-before' : 'th--drop-after');
  const wrapRect = refs.wrap.getBoundingClientRect();
  const rect = target.getBoundingClientRect();
  const x = (place === 'before' ? rect.left : rect.right) - wrapRect.left;
  refs.dropLine.style.left = `${x}px`;
  refs.dropLine.hidden = false;
}

/* ---------------------------------------------------------------- 渲染 */

function quantityMarkup(value: Quantity | null, kind: string, missing: string | null): string {
  if (!value) {
    return `<span class="q q--missing" title="${esc(missing ?? '缺少数据')}"><span class="q-value">—</span></span>`;
  }
  return `<span class="q q--${kind}"><span class="q-value">${value.value}</span><span class="q-unit">${esc(value.unit)}</span></span>`;
}

function purityAssumptionNote(assumption: RowCalculation['purityAssumption']): string {
  const detail = purityAssumptionText(assumption);
  if (detail === null) return '';
  const label = assumption === 'non-mass-indicator' ? '非质量指标 · 按 100% 估算' : '按 100% 估算';
  return `<small class="source-note source-note--pill" data-purity-assumption="${assumption}" title="${esc(detail)}">${label}</small>`;
}

function missingColumnsFor(
  row: ReagentRow,
  result: RowCalculation,
  baseline: boolean,
): { error: Set<ColumnId>; warn: Set<ColumnId> } {
  const error = new Set<ColumnId>();
  const warn = new Set<ColumnId>();
  const issue = result.issue;
  if (issue) {
    if (/averageMolarMass|molarMass|摩尔质量/i.test(issue)) error.add('mw');
    if (/equivalents|baseEquivalents|当量|\beq\b/i.test(issue)) error.add('eq');
    if (/density|密度/i.test(issue)) error.add('density');
    if (/purity|纯度/i.test(issue)) error.add('purity');
    if (baseline && /实际|基准|effectiveAmount|有效量|mass|volume|称量|体积/i.test(issue)) error.add('dose');

    if (row.mw === null || row.mw <= 0) error.add('mw');
    if (row.eq === null || row.eq <= 0) error.add('eq');
    if (
      baseline &&
      ((row.mode === 'mass' && (row.actualMassMg === null || row.actualMassMg <= 0)) ||
        (row.mode === 'volume' && (row.actualVolumeUL === null || row.actualVolumeUL <= 0)))
    ) {
      error.add('dose');
    }
    if (row.mode === 'volume' && !row.solution && densityFor(row).value === null) error.add('density');
  }

  if (!error.has('purity') && (result.purityAssumption === 'missing' || result.purityAssumption === 'non-mass-indicator')) {
    warn.add('purity');
  }
  if (!error.has('density') && densityFor(row).warnings.length > 0) {
    warn.add('density');
  }
  return { error, warn };
}

function baselinePlanSubline(ctx: RowContext): string {
  if (!state.plan?.baseline) return '';
  const { row, result } = ctx;
  const planned = row.mode === 'volume'
    ? volumeQuantity(result.volumeUL, state.autoUnit)
    : massQuantity(result.massMg, state.autoUnit);
  if (!planned) return '';
  return `<div class="qty-sub" data-baseline-plan><span class="quantity-basis">计划</span><span>${esc(quantityText(planned))}</span></div>`;
}

function mmolMarkup(ctx: RowContext): string {
  const { row, result, baseline } = ctx;
  const showPlan = !baseline || state.plan?.baseline || state.plan?.fixed.some((item) => item.rowId === row.id);
  const actual = amountQuantity(result.actualMmol);
  const actualLabel = '<span class="quantity-basis">实际</span>';
  if (!showPlan) {
    const note = actual ? purityAssumptionNote(result.purityAssumption) : '';
    return `<div class="qty-stack">
      <div class="qty-primary">${actualLabel}${quantityMarkup(actual, 'mmol', result.issue)}</div>
      ${note ? `<div class="qty-sub">${note}</div>` : ''}
    </div>`;
  }
  const actualTitle = actual ? purityAssumptionText(result.purityAssumption) ?? '实际有效量' : '缺少实际用量或有效量计算依据';
  return `<div class="qty-stack">
    <div class="qty-primary"><span class="quantity-basis">计划</span>${quantityMarkup(amountQuantity(result.mmol), 'mmol', result.issue)}</div>
    <div class="qty-sub" title="${esc(actualTitle)}"><span class="quantity-actual">${actualLabel} ${esc(quantityText(actual))}</span></div>
  </div>`;
}

function doseLine(ctx: RowContext, content: string): string {
  if (state.layout.visible.mode) return content;
  return `<div class="dose-line">${content}${doseTrigger(ctx.row, ctx.index)}</div>`;
}

function doseMarkup(ctx: RowContext, issue: string | null): string {
  const { row, result } = ctx;
  const volume = row.mode === 'volume';
  const value = volume ? volumeQuantity(result.volumeUL, state.autoUnit) : massQuantity(result.massMg, state.autoUnit);
  const actual = volume ? volumeQuantity(row.actualVolumeUL, state.autoUnit) : massQuantity(row.actualMassMg, state.autoUnit);
  const note = value ? purityAssumptionNote(result.purityAssumption) : '';
  const subParts = [
    note,
    actual ? `<span class="quantity-actual"><span class="quantity-basis">实际</span> ${esc(quantityText(actual))}</span>` : '',
  ].filter(Boolean).join('');
  return `<div class="qty-stack">
    ${doseLine(ctx, `<div class="qty-primary"><span class="quantity-basis">计划</span>${quantityMarkup(value, row.mode, issue)}</div>`)}
    ${subParts ? `<div class="qty-sub">${subParts}</div>` : ''}
  </div>`;
}
function headerCell(id: ColumnId, columns: readonly ColumnId[]): string {
  const def = column(id);
  const first = columns[0] === id;
  const classes = ['th'];
  if (def.align === 'right') classes.push('th--right');
  if (first) classes.push('th--first');
  const title = def.hint ? `${def.label}（${def.hint}）` : def.label;
  return `<th scope="col" data-col="${id}" class="${classes.join(' ')}" title="${esc(title)}">
      <div class="th-inner">
        <button type="button" class="th-grip" data-grip="${id}" data-focus="grip:${id}" aria-label="移动「${esc(def.label)}」列：拖动或用 Alt 加左右方向键"><svg class="icon icon--grip" aria-hidden="true"><use href="#i-grip"></use></svg></button>
        <span class="th-label">${esc(def.label)}</span>
      </div>
      <span class="th-resizer" data-resizer="${id}" aria-hidden="true"></span>
    </th>`;
}

function textInput(
  id: ColumnId,
  ctx: RowContext,
  field: string,
  value: string,
  label: string,
  placeholder: string,
): string {
  return `<td data-col="${id}" class="td td--left${columnsFirst(id, ctx) ? ' td--first' : ''}">
      <input class="cell-input cell-input--text" data-field="${field}" data-row="${ctx.row.id}" data-focus="${field}:${ctx.row.id}" type="text" value="${esc(value)}" aria-label="${esc(label)}" placeholder="${esc(placeholder)}" autocomplete="off" spellcheck="false">
    </td>`;
}

function numericInput(
  id: ColumnId,
  ctx: RowContext,
  field: string,
  value: number | null,
  label: string,
  rawValue = ctx.row.rawInputs[field] ?? numberValue(value),
  extraTdClass = '',
): string {
  const invalid = !isBlank(rawValue) && parseNumber(rawValue) === null;
  const tdClass = `td td--right${columnsFirst(id, ctx) ? ' td--first' : ''}${extraTdClass}`;
  const inputClass = `cell-input cell-input--num${invalid ? ' is-invalid' : ''}`;
  const invalidAttr = invalid ? ' aria-invalid="true"' : '';
  return `<td data-col="${id}" class="${tdClass}">
      <input class="${inputClass}" data-field="${field}" data-row="${ctx.row.id}" data-focus="${field}:${ctx.row.id}" type="text" inputmode="decimal" value="${esc(rawValue)}" aria-label="${esc(label)}" placeholder="—"${invalidAttr} autocomplete="off">
    </td>`;
}

function columnsFirst(id: ColumnId, ctx: RowContext): boolean {
  return visibleColumns()[0] === id && ctx.index >= 0;
}

function densityStatus(row: ReagentRow): string {
  // 编辑层保留非法原文，不能把非空非法输入文案写成“未提供”。
  if (row.densitySelection.kind === 'manual' && row.density === null && !isBlank(row.rawInputs.density ?? '')) return '密度数值无效';
  return densityFor(row).statusText;
}

function cellHtml(
  id: ColumnId,
  ctx: RowContext,
  issue: string | null,
  missing: { error: Set<ColumnId>; warn: Set<ColumnId> },
): string {
  const { row, index, baseline } = ctx;
  const missingClass = missing.error.has(id) ? ' td--missing' : missing.warn.has(id) ? ' td--missing-warn' : '';
  switch (id) {
    case 'name': {
      const hazard = regulationText(row.compoundReference?.id);
      const flag = issue
        ? `<span class="row-flag" role="img" aria-label="数据缺失：${esc(issue)}" title="${esc(issue)}"><svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg></span>`
        : '';
      const baseTag = baseline ? '<span class="baseline-tag" title="当前基准行，输入实际投料">基准</span>' : '';
      const baseAction = baseline ? '' : `<button type="button" class="baseline-choose" data-action="set-baseline" data-row="${row.id}" aria-label="设第 ${index + 1} 行为基准">设为基准</button>`;
      return `<td data-col="name" class="td td--left td--name${columnsFirst(id, ctx) ? ' td--first' : ''}${missingClass}">
          <div class="name-cell">${flag}${baseTag}<input class="cell-input cell-input--text" data-field="name" data-row="${row.id}" data-focus="name:${row.id}" type="text" value="${esc(row.name)}" aria-label="第 ${index + 1} 行试剂名称" autocomplete="off" spellcheck="false"><span class="catalog-hazard" title="${esc(hazard)}" ${hazard ? '' : 'hidden'}>${hazard ? '警示' : ''}</span>${baseAction}</div>
        </td>`;
    }
    case 'cas':
      return textInput('cas', ctx, 'cas', row.cas, `第 ${index + 1} 行 CAS 号`, 'CAS');
    case 'mw':
      return numericInput('mw', ctx, 'mw', row.mw, `第 ${index + 1} 行摩尔质量，单位 g/mol`, undefined, missingClass);
    case 'eq':
      return numericInput('eq', ctx, 'eq', row.eq, `第 ${index + 1} 行 eq，相对基准行的当量`, undefined, missingClass);
    case 'mmol':
      return `<td data-col="mmol" class="td td--right td--mmol${columnsFirst(id, ctx) ? ' td--first' : ''}${missingClass}">${mmolMarkup(ctx)}</td>`;
    case 'dose': {
      if (baseline) {
        const unit = row.mode === 'mass' ? '毫克' : '微升';
        const value = row.mode === 'mass' ? row.rawInputs.actualMassMg ?? numberValue(row.actualMassMg) : row.rawInputs.actualVolumeUL ?? numberValue(row.actualVolumeUL);
        const invalid = !isBlank(value) && parseNumber(value) === null;
        const label =
          row.mode === 'mass'
            ? `第 ${index + 1} 行实际称量，单位毫克`
            : `第 ${index + 1} 行实际体积，单位微升`;
        const planLine = baselinePlanSubline(ctx);
        return `<td data-col="dose" class="td td--right td--dose td--baseline-dose${columnsFirst(id, ctx) ? ' td--first' : ''}${missingClass}">
            <div class="qty-stack">
              ${doseLine(ctx, `<div class="dose-edit">
                <span class="quantity-basis">实际</span>
                <input class="cell-input cell-input--num cell-input--dose${invalid ? ' is-invalid' : ''}" data-field="actual" data-row="${row.id}" data-focus="actual:${row.id}" type="text" inputmode="decimal" value="${esc(value)}" aria-label="${label}" placeholder="待填写"${invalid ? ' aria-invalid="true"' : ''} autocomplete="off">
                <span class="cell-unit">${unit}</span>
              </div>`)}
              ${planLine}
            </div>
          </td>`;
      }
      return `<td data-col="dose" class="td td--right td--dose td--dose-${row.mode}${columnsFirst(id, ctx) ? ' td--first' : ''}${missingClass}">${doseMarkup(ctx, issue)}</td>`;
    }
    case 'mode':
      return `<td data-col="mode" class="td td--left${columnsFirst(id, ctx) ? ' td--first' : ''}">
          ${doseTrigger(row, index)}
        </td>`;
    case 'purity': {
      const raw = row.rawInputs.purity ?? numberValue(row.purity);
      const invalid = !isBlank(raw) && parseNumber(raw) === null;
      const options = [['unknown', unspecifiedPurityLabel(ctx.result)], ['mass-percent', '质量百分比'], ['hplc-area-percent', 'HPLC面积'], ['assay-percent', 'assay含量']].map(([value, label]) => `<option value="${value}"${row.purityKind === value ? ' selected' : ''}>${label}</option>`).join('');
      return `<td data-col="purity" class="td td--right${columnsFirst(id, ctx) ? ' td--first' : ''}${missingClass}">
          <div class="cell-inline-pair">
            <input class="cell-input cell-input--num${invalid ? ' is-invalid' : ''}" data-field="purity" data-row="${row.id}" data-focus="purity:${row.id}" type="text" inputmode="decimal" value="${esc(raw)}" aria-label="第 ${index + 1} 行纯度，单位百分比" placeholder="—"${invalid ? ' aria-invalid="true"' : ''} autocomplete="off">
            <select class="source-select" data-purity-kind="${row.id}" aria-label="第 ${index + 1} 行纯度指标">${options}</select>
          </div>
        </td>`;
    }
    case 'density': {
      const manual = row.densitySelection.kind === 'manual';
      const density = densityFor(row);
      const value = manual ? row.rawInputs.density ?? numberValue(row.density) : numberValue(density.value);
      const invalid = manual && !isBlank(value) && parseNumber(value) === null;
      return `<td data-col="density" class="td td--right${columnsFirst(id, ctx) ? ' td--first' : ''}${missingClass}">
          <div class="qty-stack">
            <div class="density-edit">
              <input class="cell-input cell-input--num${invalid ? ' is-invalid' : ''}" data-field="density" data-row="${row.id}" data-focus="density:${row.id}" type="text"${manual ? '' : ' disabled'} inputmode="decimal" value="${esc(value)}" aria-label="第 ${index + 1} 行密度，单位 g/mL" placeholder="—"${invalid ? ' aria-invalid="true"' : ''} autocomplete="off">
              <span class="cell-unit">g/mL</span>
            </div>
            <small class="source-note" data-density-status title="${esc(density.issue ?? density.warnings.join('；'))}">${esc(densityStatus(row))}</small>
          </div>
        </td>`;
    }
    case 'temp':
      return numericInput('temp', ctx, 'temp', row.temp, `第 ${index + 1} 行温度，单位摄氏度`);
    case 'bottle':
      return textInput('bottle', ctx, 'bottle', row.bottle, `第 ${index + 1} 行瓶号`, '瓶号');
    case 'note':
      return textInput('note', ctx, 'note', row.note, `第 ${index + 1} 行备注`, '备注');
    default:
      return '';
  }
}

function rowDetails(result: RowCalculation): string {
  return [result.issue, ...result.warnings,
    `目标有效量：${quantityText(amountQuantity(result.mmol))}`,
    `实际有效量：${quantityText(amountQuantity(result.actualMmol))}`,
    `理论纯质量：${quantityText(massQuantity(result.theoreticalMassMg, state.autoUnit))}`,
    `计划实际称量：${quantityText(massQuantity(result.massMg, state.autoUnit))}`,
    '基准输入为实际投料；其他行投料结果为计划量'].filter(Boolean).join('；');
}

function bodyRow(row: ReagentRow, index: number, result: RowCalculation, columns: readonly ColumnId[]): string {
  const baseline = row.id === state.baseReagentId;
  const ctx: RowContext = { row, index, baseline, result };
  const issue = result.issue;
  const missing = missingColumnsFor(row, result, baseline);
  const classes = ['row'];
  if (baseline) classes.push('is-baseline');
  if (issue) classes.push('is-incomplete');
  if (row.id === selectedRowId()) classes.push('row--selected');
  const cells = columns.map((id) => cellHtml(id, ctx, issue, missing)).join('');
  const fallback = !state.layout.visible.mode && !state.layout.visible.dose ? doseTrigger(row, index) : '';
  return `<tr class="${classes.join(' ')}" data-row="${row.id}" data-selected="${row.id === selectedRowId()}" title="${esc(rowDetails(result))}">
      ${cells}
      <td class="td td--actions"><div class="row-actions">${fallback}<button type="button" class="row-delete" data-action="delete-row" data-row="${row.id}" data-focus="delete:${row.id}" aria-label="删除第 ${index + 1} 行" title="删除该行"><svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg></button></div></td>
    </tr>`;
}

/** 定位到指定行及字段；若目标字段当前列被隐藏或不可编辑则返回 false 供外层回退到右侧详情。 */
export function focusRowField(rowId: string, field?: string): boolean {
  const container = refs?.host;
  if (!container) return false;
  const tr = container.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(rowId)}"]`);
  if (!tr) return false;
  selectRow(rowId);
  tr.scrollIntoView({ block: 'nearest' });

  if (field) {
    const direct = tr.querySelector<HTMLInputElement>(`input[data-field="${CSS.escape(field)}"]:not(:disabled)`);
    if (direct) {
      direct.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      direct.focus({ preventScroll: true });
      direct.select();
      return true;
    }
    if (field === 'purity') {
      const select = tr.querySelector<HTMLElement>('[data-purity-kind]');
      if (select) {
        select.focus({ preventScroll: true });
        return true;
      }
    }
    return false;
  }

  const input = tr.querySelector<HTMLInputElement>('input[data-field="name"]');
  if (!input) tr.tabIndex = -1;
  (input ?? tr).focus({ preventScroll: true });
  return true;
}

/** 只更新选中态的视觉标记，避免整表重绘导致输入焦点丢失。 */
export function applySelection(): void {
  const container = refs?.host;
  if (!container) return;
  const current = selectedRowId();
  for (const tr of container.querySelectorAll<HTMLElement>('tr[data-row]')) {
    const selected = tr.dataset['row'] === current;
    tr.classList.toggle('row--selected', selected);
    tr.dataset['selected'] = String(selected);
  }
}

/**
 * 数值列保持用户设定的宽度，多余空间只给文本列，避免宽屏下数字列被等比拉宽。
 */
function fitWidths(columns: readonly ColumnId[]): { widths: Record<string, number>; total: number } {
  const widths: Record<string, number> = {};
  for (const id of columns) widths[id] = state.layout.width[id];
  const base = columns.reduce((sum, id) => sum + widths[id]!, actionWidth());
  // clientWidth 会四舍五入，小数宽度向上取整可能触发横向滚动条。
  const available = availableTableWidth();
  if (available > base + 8) {
    let extra = available - base;
    // 宽屏多出来的空间只用来「放宽」，不改动用户设定的列宽比例；
    // 每个列都有上限，数字列不会被简单等比拉宽。
    const caps: Record<ColumnId, number> = {
      name: 500, dose: 400, mw: 190, mmol: 220, eq: 140, purity: 190,
      density: 200, temp: 150, bottle: 240, note: 320, cas: 200, mode: 140,
    };
    // 同格展示实际用量和方式时，优先把空余宽度分给投料结果。
    const first: ColumnId[] = state.layout.visible.mode ? ['name', 'dose'] : ['dose', 'name'];
    const order: readonly ColumnId[] = [...first, 'mmol', 'mw', 'eq', 'purity', 'density', 'bottle', 'note', 'cas', 'temp', 'mode'];
    for (let pass = 0; pass < 24 && extra > 0; pass += 1) {
      for (const id of order) {
        if (extra <= 0) break;
        const current = widths[id];
        if (current === undefined) continue;
        const room = (caps[id] ?? current) - current;
        if (room <= 0) continue;
        const give = Math.min(Math.max(4, Math.ceil(room / 3)), room, extra);
        widths[id] = current + give;
        extra -= give;
      }
    }
  }
  const total = columns.reduce((sum, id) => sum + widths[id]!, actionWidth());
  return { widths, total };
}

export function renderTable(): void {
  closeDoseMenu();
  const container = refs?.host;
  if (!container) return;
  const columns = visibleColumns();
  const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
  const focusKey = captureFocus();
  const { widths, total } = fitWidths(columns);
  const colgroup = columns
    .map((id) => `<col data-col="${id}" style="width:${widths[id]}px">`)
    .join('');
  const head = columns.map((id) => headerCell(id, columns)).join('');
  const body =
    state.rows.length === 0
      ? `<tr class="row row--empty"><td class="td td--empty" colspan="${columns.length + 1}">尚未添加试剂。点击上方「添加试剂」，或从右侧库存检索加入。</td></tr>`
      : state.rows.map((row, index) => bodyRow(row, index, results.get(row.id)!, columns)).join('');

  container.innerHTML = `<table class="dose-table" style="width:${total}px;min-width:${total}px">
      <caption class="visually-hidden">投料表格：物质的量区分计划量与实际有效量。投料结果区分计划用量与实际称量或体积。用 Tab 进入单元格，聚焦表头手柄后按 Alt 加左右方向键移动列。</caption>
      <colgroup>${colgroup}<col style="width:${actionWidth()}px"></colgroup>
      <thead>
        <tr>${head}<th scope="col" class="th th--actions"><span class="visually-hidden">行操作</span></th></tr>
      </thead>
      <tbody>${body}</tbody>
    </table>`;

  clearDropTarget();
  restoreFocus(focusKey);
}

/** 窗口或侧栏宽度变化时重算列宽，不动 DOM 结构。 */
function fitColumns(): void {
  const container = refs?.host;
  const table = container?.querySelector<HTMLTableElement>('table.dose-table');
  if (!container || !table) return;
  const columns = visibleColumns();
  const { widths, total } = fitWidths(columns);
  for (const id of columns) {
    const col = container.querySelector<HTMLTableColElement>(`col[data-col="${id}"]`);
    const width = `${widths[id]}px`;
    if (col && col.style.width !== width) col.style.width = width;
  }
  const tableWidth = `${total}px`;
  if (table.style.width !== tableWidth) table.style.width = tableWidth;
  if (table.style.minWidth !== tableWidth) table.style.minWidth = tableWidth;
}

/** 更新计算结果和详情编辑的镜像字段，保留正在编辑的输入。 */
export function refreshComputed(changedRowId: string | null = null): void {
  const container = refs?.host;
  if (!container) return;
  const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
  for (const [index, row] of state.rows.entries()) {
    const tr = container.querySelector<HTMLElement>(`tr[data-row="${row.id}"]`);
    if (!tr) continue;
    const baseline = row.id === state.baseReagentId;
    const result = results.get(row.id)!;
    const issue = result.issue;
    const missing = missingColumnsFor(row, result, baseline);
    tr.classList.toggle('is-incomplete', issue !== null);
    tr.title = rowDetails(result);

    for (const td of tr.querySelectorAll<HTMLElement>('td[data-col]')) {
      const colId = td.dataset['col'];
      if (!colId || !isColumnId(colId)) continue;
      td.classList.toggle('td--missing', missing.error.has(colId));
      td.classList.toggle('td--missing-warn', !missing.error.has(colId) && missing.warn.has(colId));
    }

    const nameCell = tr.querySelector<HTMLElement>('[data-col="name"] .name-cell');
    const badge = nameCell?.querySelector<HTMLElement>('.catalog-hazard');
    if (badge) {
      badge.title = regulationText(row.compoundReference?.id);
      badge.textContent = badge.title ? '警示' : '';
      badge.hidden = !badge.title;
    }
    const existingFlag = nameCell?.querySelector<HTMLElement>('.row-flag') ?? null;
    if (nameCell) {
      if (issue && !existingFlag) {
        const flag = document.createElement('span');
        flag.className = 'row-flag';
        flag.setAttribute('role', 'img');
        flag.setAttribute('aria-label', `数据缺失：${issue}`);
        flag.title = issue;
        flag.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-alert"></use></svg>';
        nameCell.prepend(flag);
      } else if (!issue && existingFlag) {
        existingFlag.remove();
      } else if (existingFlag) {
        existingFlag.title = issue ?? '';
        existingFlag.setAttribute('aria-label', `数据缺失：${issue ?? ''}`);
      }
    }

    const ctx: RowContext = { row, index, baseline, result };
    const unspecifiedPurity = tr.querySelector<HTMLOptionElement>('[data-purity-kind] option[value="unknown"]');
    if (unspecifiedPurity) unspecifiedPurity.textContent = unspecifiedPurityLabel(result);
    const densityNote = tr.querySelector<HTMLElement>('[data-density-status]');
    if (densityNote) {
      const density = densityFor(row);
      densityNote.textContent = densityStatus(row);
      densityNote.title = density.issue ?? density.warnings.join('；');
      if (row.densitySelection.kind === 'inventory') {
        const densityInput = tr.querySelector<HTMLInputElement>('input[data-field="density"]');
        if (densityInput) densityInput.value = numberValue(density.value);
      }
    }
    if (changedRowId === row.id) {
      const actualField = row.mode === 'mass' ? 'actualMassMg' : 'actualVolumeUL';
      const fields = {
        name: row.name,
        mw: row.rawInputs.mw ?? numberValue(row.mw),
        eq: row.rawInputs.eq ?? numberValue(row.eq),
        purity: row.rawInputs.purity ?? numberValue(row.purity),
        actual: row.rawInputs[actualField] ?? numberValue(row[actualField]),
        ...(row.densitySelection.kind === 'manual' ? { density: row.rawInputs.density ?? numberValue(row.density) } : {}),
      };
      for (const [field, value] of Object.entries(fields)) {
        const input = tr.querySelector<HTMLInputElement>(`input[data-field="${field}"]`);
        if (input && input !== document.activeElement && input.value !== value) input.value = value;
      }
      const indicator = tr.querySelector<HTMLSelectElement>('[data-purity-kind]');
      if (indicator && indicator.value !== row.purityKind) indicator.value = row.purityKind;
    }
    const mmolCell = tr.querySelector<HTMLElement>('td[data-col="mmol"]');
    if (mmolCell) mmolCell.innerHTML = mmolMarkup(ctx);
    const doseCell = tr.querySelector<HTMLElement>('td[data-col="dose"]');
    if (!baseline) {
      if (doseCell) doseCell.innerHTML = doseMarkup(ctx, issue);
    } else if (doseCell) {
      const stack = doseCell.querySelector<HTMLElement>('.qty-stack');
      const existingPlan = doseCell.querySelector<HTMLElement>('[data-baseline-plan]');
      const planned = state.plan?.baseline
        ? row.mode === 'volume'
          ? volumeQuantity(result.volumeUL, state.autoUnit)
          : massQuantity(result.massMg, state.autoUnit)
        : null;
      if (planned && stack) {
        if (existingPlan) {
          existingPlan.innerHTML = `<span class="quantity-basis">计划</span><span>${esc(quantityText(planned))}</span>`;
        } else {
          const line = document.createElement('div');
          line.className = 'qty-sub';
          line.dataset['baselinePlan'] = '';
          line.innerHTML = `<span class="quantity-basis">计划</span><span>${esc(quantityText(planned))}</span>`;
          stack.append(line);
        }
      } else if (existingPlan) {
        existingPlan.remove();
      }
    }
  }
}

/* ---------------------------------------------------------------- 交互 */

function applyField(row: ReagentRow, field: string, raw: string): void {
  switch (field) {
    case 'name':
      updateRow(row.id, { name: raw });
      return;
    case 'cas':
      updateRow(row.id, { cas: raw });
      return;
    case 'bottle':
      updateRow(row.id, { bottle: raw });
      return;
    case 'note':
      updateRow(row.id, { note: raw });
      return;
    case 'mw':
      updateRow(row.id, { mw: parseNumber(raw), rawInputs: { ...row.rawInputs, mw: raw } });
      return;
    case 'eq':
      updateRow(row.id, { eq: parseNumber(raw), rawInputs: { ...row.rawInputs, eq: raw } });
      return;
    case 'purity': {
      const purity = parseNumber(raw);
      const purityKind = purity !== null && row.purityKind === 'unknown' ? 'mass-percent' : undefined;
      updateRow(row.id, {
        purity,
        rawInputs: { ...row.rawInputs, purity: raw },
        ...(purityKind ? { purityKind } : {}),
      });
      return;
    }
    case 'density':
      updateRow(row.id, { density: parseNumber(raw), rawInputs: { ...row.rawInputs, density: raw } });
      return;
    case 'temp':
      updateRow(row.id, { temp: parseNumber(raw), rawInputs: { ...row.rawInputs, temp: raw } });
      return;
    case 'actual':
      if (row.mode === 'mass') updateRow(row.id, { actualMassMg: parseNumber(raw), rawInputs: { ...row.rawInputs, actualMassMg: raw } });
      else updateRow(row.id, { actualVolumeUL: parseNumber(raw), rawInputs: { ...row.rawInputs, actualVolumeUL: raw } });
      return;
    default:
      return;
  }
}

function onInput(event: Event): void {
  const target = event.target;
  if (!(target instanceof HTMLInputElement)) return;
  const field = target.dataset['field'];
  const rowId = target.dataset['row'];
  if (!field || !rowId) return;
  const row = findRow(rowId);
  if (!row) return;
  const raw = target.value;
  applyField(row, field, raw);
  if (NUMERIC_FIELDS.has(field)) {
    const invalid = !isBlank(raw) && parseNumber(raw) === null;
    target.classList.toggle('is-invalid', invalid);
    if (invalid) target.setAttribute('aria-invalid', 'true');
    else target.removeAttribute('aria-invalid');
  }
}

function onClick(event: MouseEvent): void {
  const target = event.target;
  // 图标是 <svg>，不是 HTMLElement；用 Element 判断，避免图标吞掉行操作与列拖动。
  if (!(target instanceof Element)) return;

  // 行选中：点击行内任意位置（含单元格输入）都会选中该行，供下方详情与异常定位联动。
  const rowElement = target.closest<HTMLElement>('tr[data-row]');
  if (rowElement?.dataset['row']) selectRow(rowElement.dataset['row']);

  const modeButton = target.closest<HTMLButtonElement>('button[data-action="dose-mode"]');
  if (modeButton) {
    event.stopPropagation();
    const row = findRow(modeButton.dataset['row'] ?? '');
    if (row && refs) toggleDoseMenu(modeButton, row, refs);
    return;
  }

  const doseCell = target.closest<HTMLElement>('td[data-col="dose"]');
  if (doseCell && !doseCell.classList.contains('td--baseline-dose') && !doseCell.querySelector('input')) {
    const rowId = rowElement?.dataset['row'];
    const row = rowId ? findRow(rowId) : undefined;
    const actualLabel = row?.mode === 'volume' ? '实际体积' : '实际称量';
    setMessage(`计划投料量由 eq 与基准行推导；已在右侧打开「试剂详情」，可直接录入${actualLabel}。`);
    if (rowId) refs?.onOpenActualInput?.(rowId);
    return;
  }

  const trigger = target.closest<HTMLElement>('[data-action]');
  if (!trigger) return;
  const action = trigger.dataset['action'];
  const rowId = trigger.dataset['row'];
  if (!rowId) return;
  if (action === 'set-baseline') { setBaseline(rowId); return; }
  if (action === 'delete-row') {
    deleteRow(rowId);
    return;
  }
}

function onPointerDown(event: PointerEvent): void {
  if (event.button !== 0) return;
  const target = event.target;
  if (!(target instanceof Element)) return;

  const grip = target.closest<HTMLElement>('[data-grip]');
  if (grip) {
    const id = grip.dataset['grip'];
    if (!id || !isColumnId(id)) return;
    drag = { id, startX: event.clientX, pointerId: event.pointerId, active: false };
    grip.setPointerCapture(event.pointerId);
    event.preventDefault();
    return;
  }

  const resizer = target.closest<HTMLElement>('[data-resizer]');
  if (resizer) {
    const id = resizer.dataset['resizer'];
    if (!id || !isColumnId(id)) return;
    const stateWidth = state.layout.width[id];
    const columnElement = refs?.host.querySelector<HTMLTableColElement>(`col[data-col="${id}"]`);
    const parsed = columnElement ? Number.parseFloat(columnElement.style.width) : Number.NaN;
    const startWidth = Number.isFinite(parsed) ? parsed : stateWidth;
    resize = { id, startX: event.clientX, startWidth, pointerId: event.pointerId, width: startWidth };
    resizer.setPointerCapture(event.pointerId);
    document.body.classList.add('is-resizing');
    event.preventDefault();
  }
}

function onPointerMove(event: PointerEvent): void {
  if (resize) {
    const def = column(resize.id);
    const delta = event.clientX - resize.startX;
    const width = Math.max(def.minWidth, Math.min(720, Math.round(resize.startWidth + delta)));
    resize.width = width;
    applyColumnWidth(resize.id, width);
    return;
  }
  if (drag) {
    if (!drag.active) {
      if (Math.abs(event.clientX - drag.startX) < 4) return;
      drag.active = true;
      document.body.classList.add('is-dragging-column');
      headerFor(drag.id)?.classList.add('th--dragging');
    }
    updateDropTarget(event.clientX);
  }
}

function onPointerUp(): void {
  if (resize) {
    const { id, width } = resize;
    saveWidth(id, width);
    setMessage(`列宽已更新：「${column(id).label}」${width}px。`);
    finishResize();
    return;
  }
  if (drag) {
    const moving = drag.active;
    const id = drag.id;
    const target = dropTarget;
    finishDrag();
    if (moving && target) moveColumn(id, target.id, target.place);
  }
}

function onDoubleClick(event: MouseEvent): void {
  const target = event.target;
  if (!(target instanceof Element)) return;
  const resizer = target.closest<HTMLElement>('[data-resizer]');
  if (!resizer) return;
  const id = resizer.dataset['resizer'];
  if (!id || !isColumnId(id)) return;
  resetColumnWidth(id);
}

function onKeyDown(event: KeyboardEvent): void {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;

  // Excel 级纵向行切换：Enter 移至下一行同列，Shift+Enter 移至上一行同列（保护中文输入法合成期）。
  if (
    event.key === 'Enter' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    target instanceof HTMLInputElement &&
    target.dataset['field'] &&
    target.dataset['row']
  ) {
    if (event.isComposing || event.keyCode === 229) return;
    const field = target.dataset['field'];
    const rowId = target.dataset['row'];
    const currentIndex = state.rows.findIndex((item) => item.id === rowId);
    if (currentIndex < 0) return;
    const step = event.shiftKey ? -1 : 1;
    event.preventDefault();

    for (let nextIndex = currentIndex + step; nextIndex >= 0 && nextIndex < state.rows.length; nextIndex += step) {
      const nextRow = state.rows[nextIndex];
      if (!nextRow) break;
      const nextInput = refs?.host.querySelector<HTMLInputElement>(
        `tr[data-row="${CSS.escape(nextRow.id)}"] input[data-field="${CSS.escape(field)}"]:not(:disabled)`,
      );
      if (nextInput) {
        selectRow(nextRow.id);
        nextInput.focus();
        nextInput.select();
        return;
      }
    }

    // 若该列仅基准行有输入框（如 actual），则柔和跳至相邻行的名称或首个可编辑单元格。
    const neighbor = state.rows[currentIndex + step];
    if (neighbor) {
      const fallback = refs?.host.querySelector<HTMLInputElement>(
        `tr[data-row="${CSS.escape(neighbor.id)}"] input[data-field="name"], tr[data-row="${CSS.escape(neighbor.id)}"] input:not(:disabled)`,
      );
      if (fallback) {
        selectRow(neighbor.id);
        fallback.focus();
        fallback.select();
      }
    }
    return;
  }

  const grip = target.closest<HTMLElement>('[data-grip]');
  if (!grip) return;
  if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
  const id = grip.dataset['grip'];
  if (!id || !isColumnId(id)) return;
  const visible = visibleColumns();
  const index = visible.indexOf(id);
  if (index < 0) return;
  const nextIndex = event.key === 'ArrowLeft' ? index - 1 : index + 1;
  const targetId = visible[nextIndex];
  if (!targetId) return;
  event.preventDefault();
  moveColumn(id, targetId, event.key === 'ArrowLeft' ? 'before' : 'after');
  window.requestAnimationFrame(() => {
    refs?.host.querySelector<HTMLElement>(`[data-grip="${id}"]`)?.focus();
  });
}

function bindEvents(): void {
  const host = refs?.host;
  if (!host) return;
  host.addEventListener('input', onInput);
  host.addEventListener('focusin', event => {
    if (!(event.target instanceof HTMLInputElement)) return;
    const rowId = event.target.dataset.row;
    if (rowId) selectRow(rowId);
  });
  host.addEventListener('change', event => {
    const target = event.target;
    if (target instanceof HTMLSelectElement && target.dataset.purityKind) {
      if (['unknown', 'mass-percent', 'hplc-area-percent', 'assay-percent'].includes(target.value)) updateRow(target.dataset.purityKind, { purityKind: target.value as UiPurityKind });
    }
  });
  host.addEventListener('click', onClick);
  host.addEventListener('pointerdown', onPointerDown);
  host.addEventListener('dblclick', onDoubleClick);
  host.addEventListener('keydown', onKeyDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
}

export function mountTable(next: TableRefs): void {
  refs = next;
  bindEvents();
  renderTable();

  let pending = 0;
  let observedWidth: number | undefined;
  const observer = new ResizeObserver(([entry]) => {
    if (!entry) return;
    const width = Math.floor(entry.contentRect.width);
    if (width === observedWidth) return;
    observedWidth = width;
    if (pending) return;
    pending = window.requestAnimationFrame(() => {
      pending = 0;
      if (!resize) fitColumns();
    });
  });
  observer.observe(next.host);
}
