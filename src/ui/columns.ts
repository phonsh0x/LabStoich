/**
 * 列管理面板：显示/隐藏列、查看列宽、恢复全部列宽。
 * 隐藏列不会删除行内数据（状态仍在 model.ts 的 ReagentRow 上）。
 */

import { COLUMNS, resetAllWidths, state, toggleColumn } from './model';

function esc(value: string): string {
  return value.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch);
}

export function renderColumnsPanel(host: HTMLElement, onClose: () => void): void {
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
      <span class="panel-note">勾选显示，拖动表头调整顺序</span>
      <button type="button" class="panel-close btn btn--small btn--icon" data-panel-close aria-label="关闭列管理"><svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg></button>
    </div>
    <ul class="column-list">${items}</ul>
    <div class="panel-actions">
      <button type="button" class="btn btn--small" data-reset-widths>恢复全部列宽</button>
    </div>`;

  const close = host.querySelector<HTMLElement>('[data-panel-close]');
  close?.addEventListener('click', () => onClose());

  const reset = host.querySelector<HTMLElement>('[data-reset-widths]');
  reset?.addEventListener('click', () => {
    resetAllWidths();
  });

  for (const input of host.querySelectorAll<HTMLInputElement>('input[data-column]')) {
    input.addEventListener('change', () => {
      const raw = input.dataset['column'];
      if (!raw) return;
      const def = COLUMNS.find((item) => item.id === raw);
      if (!def) return;
      toggleColumn(def.id);
    });
  }
}
