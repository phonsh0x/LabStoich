/**
 * 列管理面板：快速预设切换、行高密度切换、显示/隐藏列、查看列宽、恢复全部列宽与重置布局。
 * 隐藏列不会删除行内数据（状态仍在 model.ts 的 ReagentRow 上）。
 */

import { COLUMNS, PRESETS, applyPreset, isPresetId, resetAllWidths, resetLayout, setMessage, state, toggleColumn } from './model';
import { getDensityPreference, setDensityPreference } from './theme';

function esc(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch);
}

export function renderColumnsPanel(host: HTMLElement, onClose: () => void): void {
  const presets = [...PRESETS, { id: 'custom', label: '自定义' }].map((preset) => {
    const active = state.layout.preset === preset.id;
    return `<button type="button" class="col-preset-chip" data-preset="${preset.id}" aria-pressed="${String(active)}">${esc(preset.label)}</button>`;
  }).join('');
  const compact = getDensityPreference() === 'compact';

  const items = COLUMNS.map((def) => {
    const visible = state.layout.visible[def.id];
    const hint = def.hint ? esc(def.hint) : '—';
    return `<li class="column-item">
        <label class="column-check">
          <input type="checkbox" data-column="${def.id}"${visible ? ' checked' : ''}>
          <span class="column-label">${esc(def.label)}</span>
          <span class="column-hint">${hint}</span>
          <span class="column-width">${state.layout.width[def.id]}px</span>
        </label>
      </li>`;
  }).join('');

  host.innerHTML = `<div class="panel-head">
      <h2 class="panel-title">列管理</h2>
      <span class="panel-note">勾选显隐 · 拖动表头排序</span>
      <button type="button" class="panel-close btn btn--small btn--ghost btn--icon" data-panel-close aria-label="关闭列管理"><svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg></button>
    </div>
    <div class="col-presets" role="group" aria-label="显示列预设">
      <span class="col-presets-label">显示列</span>
      ${presets}
    </div>
    <div class="col-presets col-density" role="group" aria-label="表格行高密度">
      <span class="col-presets-label">行高</span>
      <button type="button" class="col-preset-chip" data-density="comfortable" aria-pressed="${String(!compact)}">舒适 (48px)</button>
      <button type="button" class="col-preset-chip" data-density="compact" aria-pressed="${String(compact)}">紧凑 (38px)</button>
    </div>
    <ul class="column-list">${items}</ul>
    <div class="panel-actions">
      <button type="button" class="btn btn--small" data-reset-widths>恢复全部列宽</button>
      <button type="button" class="btn btn--small btn--ghost" data-reset-layout>重置默认布局</button>
    </div>`;

  const close = host.querySelector<HTMLElement>('[data-panel-close]');
  close?.addEventListener('click', () => onClose());

  const resetWidthsBtn = host.querySelector<HTMLElement>('[data-reset-widths]');
  resetWidthsBtn?.addEventListener('click', () => {
    resetAllWidths();
  });

  const resetLayoutBtn = host.querySelector<HTMLElement>('[data-reset-layout]');
  resetLayoutBtn?.addEventListener('click', () => {
    resetLayout();
  });

  for (const button of host.querySelectorAll<HTMLButtonElement>('button[data-preset]')) {
    button.addEventListener('click', () => {
      const id = button.dataset['preset'];
      if (id && isPresetId(id)) {
        applyPreset(id);
        // 布局变更会重绘面板，继续从当前预设或第一项自定义列操作。
        const target = id === 'custom' ? 'input[data-column]' : `[data-preset="${id}"]`;
        host.querySelector<HTMLElement>(target)?.focus();
      }
    });
  }

  for (const button of host.querySelectorAll<HTMLButtonElement>('button[data-density]')) {
    button.addEventListener('click', () => {
      const density = button.dataset['density'];
      if (density === 'comfortable' || density === 'compact') {
        setDensityPreference(density);
        setMessage(density === 'compact' ? '表格已切换为紧凑密度（38px）。' : '表格已切换为舒适密度（48px）。');
      }
    });
  }

  for (const input of host.querySelectorAll<HTMLInputElement>('input[data-column]')) {
    input.addEventListener('change', () => {
      const raw = input.dataset['column'];
      if (!raw) return;
      const def = COLUMNS.find((item) => item.id === raw);
      if (!def) return;
      toggleColumn(def.id);
      host.querySelector<HTMLInputElement>(`input[data-column="${def.id}"]`)?.focus();
    });
  }
}
