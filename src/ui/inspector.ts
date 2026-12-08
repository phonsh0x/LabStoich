/**
 * 选中试剂详情检查区域（右侧分段检查器「试剂详情」页签）。
 * 异常诊断已独立解耦至 issue-bar.ts。
 *
 * 只读取正式计算适配层的结果（calculation.ts），并复用 model.ts 的 updateRow/setMode/setBaseline 写回，
 * 不在界面层重复任何化学计算或校验逻辑。
 */

import { calculateWorkbench, densityFor } from './calculation';
import type { RowCalculation, UiPurityKind } from './calculation';
import { amountQuantity, calculationNotices, massQuantity, parseNumber, quantityText, unspecifiedPurityLabel, volumeQuantity } from './format';
import { findRow, setBaseline, setMode, state, subscribe, updateRow } from './model';
import type { ReagentRow } from './model';
import { selectRow, selectedRowId, subscribeSelection } from './selection';

export interface InspectorRefs {
  readonly detail: HTMLElement;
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

function statusText(result: RowCalculation): string {
  return [result.issue, ...calculationNotices(result)].filter((message) => message !== null).map(friendly).join(' · ') || '数据完整';
}

function statusClass(result: RowCalculation): string {
  if (result.issue) return 'readout-error';
  if (calculationNotices(result).length > 0) return 'readout-warn';
  return 'readout-ok';
}

function densityTone(row: ReagentRow, density: ReturnType<typeof densityFor>): 'ok' | 'warn' | 'error' | 'muted' {
  if (density.issue) return row.mode === 'volume' ? 'error' : 'muted';
  if (density.warnings.length > 0) return 'warn';
  if (density.value !== null) return 'ok';
  return 'muted';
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
    const title = `实际${row.mode === 'mass' ? '称量' : '体积'}`;
    return `<label class="detail-field detail-field--wide">
        <span class="detail-label-row">
          <span class="detail-label">${title}</span>
          ${isBaseline ? '<span class="badge badge--base">基准投料</span>' : ''}
        </span>
        <span class="detail-input-wrap">
          <input class="detail-input detail-input--num" data-detail="${field}" type="text" inputmode="decimal" value="${esc(raw)}" placeholder="待填写" aria-label="${isBaseline ? '基准行' : '选中试剂'}实际${row.mode === 'mass' ? '称量质量，单位毫克' : '体积，单位微升'}" autocomplete="off">
          <span class="detail-input-suffix">${unit}</span>
        </span>
      </label>`;
  }

  function renderDetail(): void {
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : null;
    if (!row) {
      refs.detail.innerHTML = `<header class="insp-header"><h2 class="insp-title">试剂详情</h2></header>
        <div class="insp-empty-card">
          <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-flask"></use></svg></span>
          <p class="insp-empty-title">尚未选择试剂行</p>
          <p class="insp-empty-desc">点击投料表中的任意行，即可在此编辑完整物性并查看实时化学量读数。</p>
        </div>`;
      return;
    }

    const index = state.rows.findIndex((entry) => entry.id === row.id);
    const isBaseline = row.id === state.baseReagentId;
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    const result = results.get(row.id);
    if (!result) return;
    const density = densityFor(row);
    const densityNote = friendly(density.issue ?? density.warnings[0] ?? density.statusText);
    const dTone = densityTone(row, density);
    const purityKind = row.purityKind;
    const solutionSub = row.solution
      ? `瓶签 ${row.solution.concentration} ${esc(row.solution.unit)} · ${esc(row.solution.source)}`
      : '按商品溶液浓度 / 密度自动折算溶质';

    refs.detail.innerHTML = `
      <header class="insp-header">
        <h2 class="insp-title">试剂详情</h2>
        <span class="count-pill insp-row-pill">第 ${index + 1} 行</span>
        <span class="insp-spacer"></span>
        <div class="insp-header-actions">
          ${isBaseline ? '<span class="badge badge--base">基准</span>' : '<button type="button" class="btn btn--ghost" data-detail-action="set-baseline">设为基准</button>'}
          <button type="button" class="btn btn--ghost" data-detail-action="locate" title="在投料表中定位并聚焦该行"><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg><span>定位</span></button>
        </div>
      </header>

      <section class="insp-card" aria-label="基本与投料设置">
        <div class="insp-card-head">
          <span class="insp-card-title">基本与投料</span>
        </div>

        <label class="detail-field">
          <span class="detail-label">试剂名称</span>
          <input class="detail-input" data-detail="name" type="text" value="${esc(row.name)}" placeholder="输入名称或别名…" aria-label="选中试剂名称" autocomplete="off" spellcheck="false">
        </label>

        <div class="detail-field">
          <span class="detail-label">计量模式</span>
          <div class="detail-mode-seg" role="group" aria-label="切换计量模式">
            <button type="button" class="detail-mode-btn detail-mode-btn--mass" data-detail-mode="mass" aria-pressed="${String(row.mode === 'mass')}">质量 (mg/g)</button>
            <button type="button" class="detail-mode-btn detail-mode-btn--volume" data-detail-mode="volume" aria-pressed="${String(row.mode === 'volume')}">体积 (µL/mL)</button>
          </div>
        </div>

        <button type="button" class="insp-action-row" data-detail-action="solution" aria-label="商品溶液投料"${editorBlocked() ? ' disabled' : ''}>
          <span class="insp-action-icon"><svg class="icon" aria-hidden="true"><use href="#i-flask"></use></svg></span>
          <span class="insp-action-text">
            <span class="insp-action-title">商品溶液投料</span>
            <span class="insp-action-sub">${solutionSub}</span>
          </span>
          <svg class="icon insp-action-caret" aria-hidden="true"><use href="#i-chevron-right"></use></svg>
        </button>

        ${
          row.compoundReference
            ? `<details class="insp-disclosure">
                <summary><svg class="icon" aria-hidden="true"><use href="#i-chevron-right"></use></svg><span>已关联化合物来源</span></summary>
                <div class="insp-disclosure-body">
                  <span>${esc(row.compoundReference.id)} · ${esc(row.compoundReference.source)}</span>
                  ${row.compoundReference.density ? `<span>${esc(row.compoundReference.density.source)} · ${row.compoundReference.density.temperatureC} °C · ${esc(row.compoundReference.density.condition)}</span>` : ''}
                </div>
              </details>`
            : ''
        }
      </section>

      <section class="insp-card" aria-label="物性与计量参数">
        <div class="insp-card-head">
          <span class="insp-card-title">物性与计量</span>
        </div>

        <div class="detail-grid">
          <label class="detail-field">
            <span class="detail-label">摩尔质量 g/mol</span>
            <input class="detail-input detail-input--num" data-detail="mw" type="text" inputmode="decimal" value="${esc(row.rawInputs.mw ?? numberValue(row.mw))}" placeholder="—" aria-label="选中试剂摩尔质量，单位 g/mol" autocomplete="off">
          </label>

          <label class="detail-field">
            <span class="detail-label">eq（当量）</span>
            <input class="detail-input detail-input--num" data-detail="eq" type="text" inputmode="decimal" value="${esc(row.rawInputs.eq ?? numberValue(row.eq))}" placeholder="—" aria-label="选中试剂 eq" autocomplete="off">
          </label>

          <div class="detail-field detail-field--wide">
            <label class="detail-label" for="detail-purity-input">纯度 % 与纯度类型</label>
            <div class="detail-purity-row">
              <input id="detail-purity-input" class="detail-input detail-input--num" data-detail="purity" type="text" inputmode="decimal" value="${esc(row.rawInputs.purity ?? numberValue(row.purity))}" placeholder="100" aria-label="选中试剂纯度百分比" autocomplete="off">
              <select class="select" data-detail="purityKind" aria-label="选中试剂纯度指标">
                ${PURITY_OPTIONS.map(([value, label]) => `<option value="${value}"${purityKind === value ? ' selected' : ''}>${value === 'unknown' ? unspecifiedPurityLabel(result) : label}</option>`).join('')}
              </select>
            </div>
          </div>

          <label class="detail-field detail-field--wide">
            <span class="detail-label">密度</span>
            <span class="detail-input-wrap">
              <input class="detail-input detail-input--num" data-detail="density" type="text" inputmode="decimal" value="${esc(row.densitySelection.kind === 'manual' ? row.rawInputs.density ?? numberValue(row.density) : numberValue(density.value))}" placeholder="—" aria-label="选中试剂密度，单位 g/mL" autocomplete="off"${row.densitySelection.kind === 'manual' ? '' : ' disabled'}>
              <span class="detail-input-suffix">g/mL</span>
            </span>
            <span class="detail-status-pill" data-detail-density-hint data-tone="${dTone}">${esc(densityNote)}</span>
          </label>

          ${actualMarkup(row, isBaseline)}
        </div>
      </section>

      <section class="insp-card insp-card--readout" data-detail-readout aria-label="实时计算读数">
        <div class="insp-card-head">
          <span class="insp-card-title">实时计算读数</span>
        </div>
        <dl class="readout-list">
          <div><dt>物质的量</dt><dd class="readout-val--mmol">${quantityText(amountQuantity(result.mmol))}</dd></div>
          <div><dt>${row.mode === 'mass' ? '计划称量' : '计划体积'}</dt><dd class="readout-val--${row.mode}">${doseText(row, result)}</dd></div>
          <div><dt>实际有效量</dt><dd>${quantityText(amountQuantity(result.actualMmol))}</dd></div>
          <div><dt>数据状态</dt><dd data-detail-status class="${statusClass(result)}">${esc(statusText(result))}</dd></div>
        </dl>
      </section>`;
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
    cells[1]!.className = `readout-val--${row.mode}`;
    cells[2]!.textContent = quantityText(amountQuantity(result.actualMmol));
    const statusCell = cells[3]!;
    statusCell.textContent = statusText(result);
    statusCell.className = statusClass(result);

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
    if (densityHint) {
      densityHint.textContent = friendly(density.issue ?? density.warnings[0] ?? density.statusText);
      densityHint.dataset['tone'] = densityTone(row, density);
    }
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
      case 'purity': {
        const purity = parseNumber(raw);
        const purityKind = purity !== null && row.purityKind === 'unknown' ? 'mass-percent' : undefined;
        updateRow(row.id, {
          purity,
          rawInputs: { ...row.rawInputs, purity: raw },
          ...(purityKind ? { purityKind } : {}),
        });
        break;
      }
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
    if (!(target instanceof Element)) return;

    const modeButton = target.closest<HTMLElement>('[data-detail-mode]');
    if (modeButton) {
      const nextMode = modeButton.dataset['detailMode'];
      const rowId = selectedRowId();
      if (rowId && (nextMode === 'mass' || nextMode === 'volume')) {
        setMode(rowId, nextMode);
      }
      return;
    }

    const action = target.closest<HTMLElement>('[data-detail-action]')?.dataset['detailAction'];
    if (action === 'solution' && !editorBlocked()) {
      const id = selectedRowId();
      const selected = id ? findRow(id) : undefined;
      if (selected) {
        void import('./commercial-solution-dialog')
          .then((m) => m.openCommercialSolution(selected, editorBlocked))
          .catch((error) => console.error(error));
      }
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

  subscribe((change) => {
    if (change.kind === 'status') return;
    if (change.kind === 'value') {
      refreshDetailComputed();
      return;
    }
    renderDetail();
  });

  subscribeSelection(() => {
    renderDetail();
  });

  renderDetail();
}
