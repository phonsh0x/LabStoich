/**
 * 选中试剂详情与异常检查区域。
 *
 * 只读取正式计算适配层的结果（calculation.ts），并复用 model.ts 的 updateRow 写回，
 * 不在界面层重复任何化学计算或校验逻辑。
 */

import { calculateWorkbench, densityFor } from './calculation';
import type { RowCalculation, UiPurityKind } from './calculation';
import { amountQuantity, calculationNotices, massQuantity, parseNumber, quantityText, unspecifiedPurityLabel, volumeQuantity } from './format';
import { findRow, setBaseline, state, subscribe, updateRow } from './model';
import type { ReagentRow } from './model';
import { selectRow, selectedRowId, subscribeSelection } from './selection';

export interface InspectorRefs {
  readonly detail: HTMLElement;
  readonly issues: HTMLElement;
}

interface RowIssue {
  readonly rowId: string;
  readonly rowNumber: number;
  readonly name: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
}

const PURITY_OPTIONS: ReadonlyArray<readonly [UiPurityKind, string]> = [
  ['unknown', '指标未确认'],
  ['mass-percent', '质量百分比'],
  ['hplc-area-percent', 'HPLC 面积'],
  ['assay-percent', 'assay 含量'],
];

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

/** 正式核心的错误消息是字段路径，界面上换成可读说法；不改动业务判定。 */
function friendly(message: string): string {
  return message
    .replace(/averageMolarMass\.value/g, '摩尔质量')
    .replace(/\bequivalents\b/g, 'eq（当量）')
    .replace(/\bmolarMass\b/g, '摩尔质量')
    .replace(/densityGPerMl/g, '密度 g/mL')
    .replace(/effectiveAmount/g, '有效量')
    .replace(/：未填写/g, '未填写')
    .replace(/：不是有限数值/g, '不是有效数字');
}

function numberValue(value: number | null): string {
  return value === null ? '' : String(value);
}

function collectIssues(results: ReadonlyMap<string, RowCalculation>): RowIssue[] {
  const issues: RowIssue[] = [];
  state.rows.forEach((row, index) => {
    const result = results.get(row.id);
    if (!result) return;
    const label = row.name.trim() === '' ? '未命名试剂' : row.name.trim();
    if (result.issue) {
      issues.push({ rowId: row.id, rowNumber: index + 1, name: label, severity: 'error', message: friendly(result.issue) });
    }
    for (const warning of calculationNotices(result)) {
      issues.push({ rowId: row.id, rowNumber: index + 1, name: label, severity: 'warning', message: friendly(warning) });
    }
  });
  return issues;
}

function statusText(result: RowCalculation): string {
  return [result.issue, ...calculationNotices(result)].filter(message => message !== null).map(friendly).join(' · ') || '数据完整';
}

export function mountInspector(refs: InspectorRefs, locateRow: (rowId: string) => void, editorBlocked: () => boolean = () => false): void {
  function doseText(row: ReagentRow, result: RowCalculation): string {
    const value = row.mode === 'volume'
      ? volumeQuantity(result.volumeUL, state.autoUnit)
      : massQuantity(result.massMg, state.autoUnit);
    return `${quantityText(value)}`;
  }

  function actualMarkup(row: ReagentRow, isBaseline: boolean): string {
    const field = row.mode === 'mass' ? 'actualMassMg' : 'actualVolumeUL';
    const raw = row.mode === 'mass'
      ? row.rawInputs.actualMassMg ?? numberValue(row.actualMassMg)
      : row.rawInputs.actualVolumeUL ?? numberValue(row.actualVolumeUL);
    const unit = row.mode === 'mass' ? 'mg' : 'µL';
    return `<label class="detail-field detail-field--edit">
        <span class="detail-label">实际${row.mode === 'mass' ? '称量' : '体积'}</span>
        <span class="detail-edit-row">
          <input class="detail-input" data-detail="${field}" type="text" inputmode="decimal" value="${esc(raw)}" aria-label="${isBaseline ? '基准行' : '选中试剂'}实际${row.mode === 'mass' ? '称量质量，单位毫克' : '体积，单位微升'}"><span class="detail-unit">${unit}</span>
        </span>
      </label>`;
  }

  function renderDetail(): void {
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : null;
    if (!row) {
      refs.detail.innerHTML = `<header class="card-head"><h2 class="card-title">当前试剂详情</h2></header><p class="empty-note">尚未添加试剂。</p>`;
      return;
    }
    const index = state.rows.findIndex((entry) => entry.id === row.id);
    const isBaseline = row.id === state.baseReagentId;
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    const result = results.get(row.id);
    if (!result) return;
    const density = densityFor(row);
    const densityNote = friendly(density.issue ?? density.warnings[0] ?? density.statusText);
    const purityKind = row.purityKind;

    refs.detail.innerHTML = `
      <header class="card-head">
        <h2 class="card-title">当前试剂详情</h2>
        <span class="count-pill">第 ${index + 1} 行</span>
        ${isBaseline ? '<span class="badge badge--base">基准</span>' : `<button type="button" class="btn btn--small btn--ghost" data-detail-action="set-baseline">设为基准</button>`}
        <span class="card-head-spacer"></span>
        <button type="button" class="btn btn--small btn--ghost" data-detail-action="locate">在表格中定位</button>
      </header>
      <div class="detail-field">
        <button type="button" class="btn btn--small btn--ghost" data-detail-action="solution"${editorBlocked() ? ' disabled' : ''}>商品溶液投料</button>
        ${row.solution ? `<span>瓶签 ${row.solution.concentration} ${esc(row.solution.unit)} · ${esc(row.solution.source)}</span>` : ''}
      </div>
      ${row.compoundReference ? `<details><summary>已关联化合物来源</summary><p>${esc(row.compoundReference.id)} · ${esc(row.compoundReference.source)}</p>${row.compoundReference.density ? `<p>${esc(row.compoundReference.density.source)} · ${row.compoundReference.density.temperatureC} °C · ${esc(row.compoundReference.density.condition)}</p>` : ''}</details>` : ''}
      <div class="detail-grid">
        <label class="detail-field detail-field--wide">
          <span class="detail-label">试剂名称</span>
          <input class="detail-input" data-detail="name" type="text" value="${esc(row.name)}" aria-label="选中试剂名称" autocomplete="off" spellcheck="false">
        </label>
        <label class="detail-field">
          <span class="detail-label">摩尔质量 g/mol</span>
          <input class="detail-input" data-detail="mw" type="text" inputmode="decimal" value="${esc(row.rawInputs.mw ?? numberValue(row.mw))}" aria-label="选中试剂摩尔质量，单位 g/mol" autocomplete="off">
        </label>
        <label class="detail-field">
          <span class="detail-label">eq</span>
          <input class="detail-input" data-detail="eq" type="text" inputmode="decimal" value="${esc(row.rawInputs.eq ?? numberValue(row.eq))}" aria-label="选中试剂 eq" autocomplete="off">
        </label>
        <label class="detail-field">
          <span class="detail-label">纯度 %</span>
          <span class="detail-edit-row">
            <input class="detail-input" data-detail="purity" type="text" inputmode="decimal" value="${esc(row.rawInputs.purity ?? numberValue(row.purity))}" aria-label="选中试剂纯度百分比" autocomplete="off">
            <select class="select select--small" data-detail="purityKind" aria-label="选中试剂纯度指标">
              ${PURITY_OPTIONS.map(([value, label]) => `<option value="${value}"${purityKind === value ? ' selected' : ''}>${value === 'unknown' ? unspecifiedPurityLabel(result) : label}</option>`).join('')}
            </select>
          </span>
        </label>
        <label class="detail-field">
          <span class="detail-label">密度 g/mL</span>
          <span class="detail-edit-row">
            <input class="detail-input" data-detail="density" type="text" inputmode="decimal" value="${esc(row.densitySelection.kind === 'manual' ? row.rawInputs.density ?? numberValue(row.density) : numberValue(density.value))}" aria-label="选中试剂密度，单位 g/mL" autocomplete="off"${row.densitySelection.kind === 'manual' ? '' : ' disabled'}>
          </span>
          <span class="detail-hint" data-detail-density-hint>${esc(densityNote)}</span>
        </label>
        ${actualMarkup(row, isBaseline)}
        <div class="detail-field detail-field--wide detail-readout" data-detail-readout>
          <span class="detail-label">计算结果</span>
          <dl class="readout-list">
            <div><dt>物质的量</dt><dd>${quantityText(amountQuantity(result.mmol))}</dd></div>
            <div><dt>${row.mode === 'mass' ? '计划称量' : '计划体积'}</dt><dd>${doseText(row, result)}</dd></div>
            <div><dt>实际有效量</dt><dd>${quantityText(amountQuantity(result.actualMmol))}</dd></div>
            <div><dt>状态</dt><dd data-detail-status class="${result.issue ? 'readout-warn' : 'readout-ok'}">${esc(statusText(result))}</dd></div>
          </dl>
        </div>
      </div>`;
  }

  function refreshDetailComputed(): void {
    const readout = refs.detail.querySelector<HTMLElement>('[data-detail-readout]');
    if (!readout) return;
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : null;
    if (!row) return;
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    const result = results.get(row.id);
    if (!result) return;
    const cells = readout.querySelectorAll<HTMLElement>('dd');
    if (cells.length < 4) return;
    cells[0]!.textContent = quantityText(amountQuantity(result.mmol));
    cells[1]!.textContent = doseText(row, result);
    cells[2]!.textContent = quantityText(amountQuantity(result.actualMmol));
    const statusCell = cells[3]!;
    statusCell.textContent = statusText(result);
    statusCell.className = result.issue ? 'readout-warn' : 'readout-ok';

    // 与表格共享同一份正式状态：未被聚焦的字段跟随模型刷新，不打断正在输入的光标。
    const actualField = row.mode === 'mass' ? 'actualMassMg' : 'actualVolumeUL';
    const density = densityFor(row);
    const fields: ReadonlyArray<readonly [string, string]> = [
      ['name', row.name],
      ['mw', row.rawInputs.mw ?? numberValue(row.mw)],
      ['eq', row.rawInputs.eq ?? numberValue(row.eq)],
      ['purity', row.rawInputs.purity ?? numberValue(row.purity)],
      ['density', row.densitySelection.kind === 'manual' ? row.rawInputs.density ?? numberValue(row.density) : numberValue(density.value)],
      [actualField, row.rawInputs[actualField] ?? numberValue(row[actualField])],
    ];
    for (const [field, value] of fields) {
      const input = refs.detail.querySelector<HTMLInputElement>(`[data-detail="${field}"]`);
      if (input && input !== document.activeElement && input.value !== value) input.value = value;
    }
    const indicator = refs.detail.querySelector<HTMLSelectElement>('[data-detail="purityKind"]');
    if (indicator && indicator.value !== row.purityKind) indicator.value = row.purityKind;
    const unspecified = indicator?.querySelector<HTMLOptionElement>('option[value="unknown"]');
    if (unspecified) unspecified.textContent = unspecifiedPurityLabel(result);
    const densityHint = refs.detail.querySelector<HTMLElement>('[data-detail-density-hint]');
    if (densityHint) densityHint.textContent = friendly(density.issue ?? density.warnings[0] ?? density.statusText);
  }

  function renderIssues(): void {
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    const issues = collectIssues(results);
    const errors = issues.filter((issue) => issue.severity === 'error').length;
    const warnings = issues.length - errors;

    if (issues.length === 0) {
      refs.issues.innerHTML = `
        <header class="card-head">
          <h2 class="card-title">异常检查</h2>
          <span class="badge badge--ok">无异常</span>
        </header>
        <p class="empty-note">当前没有需要检查的计算问题。</p>`;
      refs.issues.classList.add('is-empty');
      return;
    }
    refs.issues.classList.remove('is-empty');
    refs.issues.innerHTML = `
      <header class="card-head">
        <h2 class="card-title">异常检查</h2>
        <span class="badge badge--error">${errors} 个错误</span>
        <span class="badge badge--warn">${warnings} 个提示</span>
        <span class="card-head-spacer"></span>
        <span class="card-note">点击定位到对应行</span>
      </header>
      <ul class="issue-list">
        ${issues
          .map(
            (issue) => `<li class="issue issue--${issue.severity}">
              <button type="button" class="issue-button" data-issue-row="${issue.rowId}">
                <span class="issue-dot" aria-hidden="true"></span>
                <span class="issue-text">
                  <span class="issue-row">第 ${issue.rowNumber} 行 · ${esc(issue.name)}</span>
                  <span class="issue-message">${esc(issue.message)}</span>
                </span>
                <span class="issue-severity">${issue.severity === 'error' ? '错误' : '提示'}</span>
              </button>
            </li>`,
          )
          .join('')}
      </ul>`;
  }

  refs.detail.addEventListener('input', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLInputElement)) return;
    const field = target.dataset['detail'];
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : null;
    if (!field || !row) return;
    const raw = target.value;
    switch (field) {
      case 'name':
        updateRow(row.id, { name: raw });
        break;
      case 'mw':
        updateRow(row.id, { mw: parseNumber(raw), rawInputs: { ...row.rawInputs, mw: raw } });
        break;
      case 'eq':
        updateRow(row.id, { eq: parseNumber(raw), rawInputs: { ...row.rawInputs, eq: raw } });
        break;
      case 'purity':
        updateRow(row.id, { purity: parseNumber(raw), rawInputs: { ...row.rawInputs, purity: raw } });
        break;
      case 'density':
        updateRow(row.id, { density: parseNumber(raw), rawInputs: { ...row.rawInputs, density: raw } });
        break;
      case 'actualMassMg':
        updateRow(row.id, { actualMassMg: parseNumber(raw), rawInputs: { ...row.rawInputs, actualMassMg: raw } });
        break;
      case 'actualVolumeUL':
        updateRow(row.id, { actualVolumeUL: parseNumber(raw), rawInputs: { ...row.rawInputs, actualVolumeUL: raw } });
        break;
      default:
        break;
    }
  });

  refs.detail.addEventListener('change', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement)) return;
    if (target.dataset['detail'] !== 'purityKind') return;
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : null;
    if (!row) return;
    updateRow(row.id, { purityKind: target.value as UiPurityKind });
  });

  refs.detail.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const action = target.closest<HTMLElement>('[data-detail-action]')?.dataset['detailAction'];
    if (action === 'solution' && !editorBlocked()) {
      const id = selectedRowId();
      const selected = id ? findRow(id) : undefined;
      if (selected) void import('./commercial-solution-dialog').then(m => m.openCommercialSolution(selected, editorBlocked))
        .catch(error => console.error(error));
      return;
    }
    const rowId = selectedRowId();
    if (!action || !rowId) return;
    if (action === 'locate') locateRow(rowId);
    if (action === 'set-baseline') {
      const row = findRow(rowId);
      if (row) {
        setBaseline(row.id);
        selectRow(row.id);
        locateRow(row.id);
      }
    }
  });

  refs.issues.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement)) return;
    const rowId = target.closest<HTMLElement>('[data-issue-row]')?.dataset['issueRow'];
    if (!rowId) return;
    selectRow(rowId);
    locateRow(rowId);
  });

  subscribe((change) => {
    if (change.kind === 'status') return;
    if (change.kind === 'value') {
      refreshDetailComputed();
      renderIssues();
      return;
    }
    renderDetail();
    renderIssues();
  });

  subscribeSelection(() => {
    renderDetail();
  });

  renderDetail();
  renderIssues();
}
