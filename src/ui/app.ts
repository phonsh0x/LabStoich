/**
 * 工作台入口：挂载表格、库存检索、选中详情与异常检查，绑定工具栏并串联状态变更。
 */

import {
  addRow,
  applyPreset,
  isPresetId,
  resetLayout,
  setAutoUnit,
  setMessage,
  setReactionName,
  state,
  subscribe,
  undoDelete,
} from './model';
import type { Change } from './model';
import { calculateWorkbench } from './calculation';
import { mountSearch } from './search';
import { renderColumnsPanel } from './columns';
import { applySelection, mountTable, refreshComputed, renderTable } from './table';
import { mountInspector } from './inspector';
import { preferences, setSearchCollapsed } from './preferences';
import { selectRow, selectedRowId, subscribeSelection } from './selection';
import { amountQuantity, calculationNotices, massQuantity, quantityText, volumeQuantity } from './format';
import { mountReactionLocations } from './reaction-locations';
import { workbenchDatabaseName } from './import/access';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少页面元素 #${id}`);
  return element as T;
}

export function initWorkbench(inventoryWriteBlock: () => string | null, editorBlocked: () => boolean = () => false): void {
  const tableHost = byId<HTMLElement>('table-host');
  const tableWrap = byId<HTMLElement>('table-wrap');
  const dropLine = byId<HTMLElement>('drop-line');
  const panel = byId<HTMLElement>('column-panel');
  const columnsButton = byId<HTMLButtonElement>('btn-columns');
  const presetSelect = byId<HTMLSelectElement>('preset-select');
  const autoUnit = byId<HTMLInputElement>('auto-unit');
  const messageField = byId<HTMLElement>('message');
  const rowSummary = byId<HTMLElement>('row-summary');
  const dataSummary = byId<HTMLElement>('data-summary');
  const undoButton = byId<HTMLButtonElement>('btn-undo-delete');
  const topUndoButton = byId<HTMLButtonElement>('btn-undo-delete-top');
  const searchPanel = byId<HTMLElement>('search-panel');
  const searchToggle = byId<HTMLButtonElement>('btn-toggle-search');
  const searchClose = byId<HTMLButtonElement>('btn-close-search');
  const compactLayout = window.matchMedia('(max-width: 960px)');
  let compactSearchOpen = false;
  let searchOpener: HTMLElement = searchToggle;
  const reactionInput = byId<HTMLInputElement>('reaction-name');
  const summaryBaseName = byId<HTMLElement>('summary-base-name');
  const summaryBaseMeta = byId<HTMLElement>('summary-base-meta');
  const summaryRows = byId<HTMLElement>('summary-rows');
  const summaryModes = byId<HTMLElement>('summary-modes');
  const summaryIssuesValue = byId<HTMLElement>('summary-issues-value');
  const summaryIssues = byId<HTMLElement>('summary-issues');
  const summaryLayout = byId<HTMLElement>('summary-layout');

  reactionInput.value = state.reactionName;

  // 备份菜单点击任一条目后收起；点击菜单外或按 Escape 也收起，避免浮层盖住导入向导。
  const backupMenu = document.querySelector<HTMLDetailsElement>('.backup-menu');
  const closeBackupMenu = (): void => { backupMenu?.removeAttribute('open'); };
  backupMenu?.addEventListener('click', (event) => {
    if ((event.target as HTMLElement).closest('.backup-actions')) closeBackupMenu();
  });
  document.addEventListener('click', (event) => {
    if (backupMenu?.open && !backupMenu.contains(event.target as Node)) closeBackupMenu();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeBackupMenu();
  });

  let panelOpen = false;

  mountTable({ host: tableHost, wrap: tableWrap, dropLine });
  mountSearch(byId<HTMLElement>('search-host'));
  function locateRow(rowId: string): void {
    const tr = tableHost.querySelector<HTMLElement>(`tr[data-row="${CSS.escape(rowId)}"]`);
    if (!tr) return;
    if (compactLayout.matches && compactSearchOpen) setSidebar(true, false);
    selectRow(rowId);
    tr.scrollIntoView({ block: 'nearest' });
    const input = tr.querySelector<HTMLInputElement>('input[data-field="name"]');
    if (!input) tr.tabIndex = -1;
    (input ?? tr).focus({ preventScroll: true });
  }
  mountInspector({ detail: byId<HTMLElement>('detail-panel'), issues: byId<HTMLElement>('issue-panel') }, locateRow, editorBlocked);
  const reactionLocations = mountReactionLocations(searchPanel, byId('locator-top-status'), () => setSidebar(false), locateRow);
  const queryLocationsButton = byId<HTMLButtonElement>('btn-query-locations');
  queryLocationsButton.addEventListener('click', () => {
    if (!compactSearchOpen) searchOpener = queryLocationsButton;
    void reactionLocations.query();
  });
  byId<HTMLButtonElement>('btn-reaction-concentration').onclick = () => {
    void import('./reaction-concentration-dialog').then(m => m.openReactionConcentration(editorBlocked))
      .catch(error => setMessage(error instanceof Error ? error.message : String(error)));
  };
  const catalogButton = byId<HTMLButtonElement>('btn-compound-library');
  let openCatalog: (() => void) | undefined;
  catalogButton.onclick = async () => {
    catalogButton.disabled = true;
    try {
      openCatalog ??= (await import('./compound-library')).mountCompoundLibrary(workbenchDatabaseName(), inventoryWriteBlock);
      openCatalog();
    } catch {
      setMessage('化合物库载入失败，请重新打开工作台后重试。');
    } finally { catalogButton.disabled = false; }
  };

  function positionPanel(): void {
    const rect = columnsButton.getBoundingClientRect();
    const width = panel.offsetWidth || 328;
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 12));
    const top = Math.min(rect.bottom + 6, window.innerHeight - 12);
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function closePanel(): void {
    panelOpen = false;
    panel.hidden = true;
    columnsButton.setAttribute('aria-expanded', 'false');
  }

  function openPanel(): void {
    panelOpen = true;
    panel.hidden = false;
    positionPanel();
    columnsButton.setAttribute('aria-expanded', 'true');
    renderColumnsPanel(panel, closePanel);
  }

  function applySearchState(): void {
    const collapsed = compactLayout.matches ? !compactSearchOpen : preferences().searchCollapsed;
    document.body.classList.toggle('search-closed', collapsed);
    searchToggle.setAttribute('aria-expanded', String(!collapsed));
    searchToggle.setAttribute('aria-label', collapsed ? '展开库存检索' : '收起库存检索');
    searchToggle.title = collapsed ? '展开库存检索' : '收起库存检索';
    searchToggle.dataset['collapsed'] = String(collapsed);
  }

  function setSidebar(collapsed: boolean, restoreFocus = true): void {
    if (compactLayout.matches) {
      if (compactSearchOpen === !collapsed) return;
      compactSearchOpen = !collapsed;
      applySearchState();
      if (!collapsed) searchClose.focus();
      else if (restoreFocus) searchOpener.focus();
      return;
    }
    if (preferences().searchCollapsed !== collapsed) setSearchCollapsed(collapsed);
    applySearchState();
  }

  function renderStatus(): void {
    rowSummary.textContent = `${state.rows.length} 行`;
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    let issues = 0;
    let warningCount = 0;
    let baseline = null as (typeof state.rows)[number] | null;
    let massMode = 0;
    let volumeMode = 0;
    for (const row of state.rows) {
      const result = results.get(row.id);
      if (result?.issue) issues += 1;
      if (result) warningCount += calculationNotices(result).length;
      if (row.id === state.baseReagentId) baseline = row;
      if (row.mode === 'mass') massMode += 1;
      else volumeMode += 1;
    }
    dataSummary.textContent = issues === 0 ? '数据完整' : `${issues} 行待检查`;
    dataSummary.classList.toggle('is-warn', issues > 0);
    messageField.textContent = state.message;
    undoButton.hidden = state.lastDeleted === null;
    topUndoButton.disabled = state.lastDeleted === null;
    autoUnit.checked = state.autoUnit;
    presetSelect.value = state.layout.preset;

    summaryRows.textContent = `${state.rows.length} 行`;
    summaryModes.textContent = `${massMode} 行质量 · ${volumeMode} 行体积`;
    summaryLayout.textContent = `${Object.values(state.layout.visible).filter(Boolean).length} 列可见`;

    if (baseline) {
      const result = results.get(baseline.id);
      const target = amountQuantity(result?.mmol ?? null);
      summaryBaseName.textContent = baseline.name.trim() === '' ? '未命名试剂' : baseline.name.trim();
      const actual = baseline.mode === 'mass' ? massQuantity(baseline.actualMassMg, state.autoUnit) : volumeQuantity(baseline.actualVolumeUL, state.autoUnit);
      const amount = target === null ? '有效量待确认' : `${state.plan?.baseline ? '计划有效量' : '有效量'} ${quantityText(target)}`;
      summaryBaseMeta.textContent = `实际 ${quantityText(actual)} · ${amount}`;
    } else {
      summaryBaseName.textContent = '—';
      summaryBaseMeta.textContent = '尚未选择基准行';
    }

    summaryIssuesValue.textContent = issues === 0 ? '完整' : `${issues} 行`;
    summaryIssuesValue.classList.toggle('is-warn', issues > 0);
    summaryIssues.textContent = warningCount === 0
      ? (issues === 0 ? '没有缺少计算依据的行' : '缺少计算依据，见右侧检查')
      : `${warningCount} 条提示需复核`;
  }

  undoButton.addEventListener('click', () => {
    undoDelete();
    selectRow(selectedRowId());
  });
  topUndoButton.addEventListener('click', () => {
    undoDelete();
    selectRow(selectedRowId());
  });

  subscribe((change: Change) => {
    if (change.kind === 'value') refreshComputed(change.rowId);
    else if (change.kind !== 'status') {
      renderTable();
      applySelection();
    }
    // status 不改变反应输入；列面板仍在下方按最新列宽刷新。
    if (change.kind === 'status') messageField.textContent = state.message;
    else renderStatus();
    if (panelOpen) renderColumnsPanel(panel, closePanel);
  });

  subscribeSelection(() => applySelection());

  byId<HTMLButtonElement>('btn-add-row').addEventListener('click', () => {
    const row = addRow();
    setMessage(`已添加第 ${state.rows.length} 行。`);
    selectRow(row.id);
    window.requestAnimationFrame(() => {
      tableHost.querySelector<HTMLElement>(`[data-focus="name:${row.id}"]`)?.focus();
    });
  });

  columnsButton.addEventListener('click', () => {
    if (panelOpen) closePanel();
    else openPanel();
  });

  const importButton = byId<HTMLButtonElement>('btn-import');
  let loadingImport = false;
  importButton.addEventListener('click', async () => {
    if (loadingImport || document.getElementById('wizard-title')) return;
    loadingImport = true;
    try {
      const { mountImportWizard } = await import('./import/wizard');
      mountImportWizard({ inventoryWriteBlock, onClose: message => {
        if (message) setMessage(message);
        void reactionLocations.checkRevision();
      } });
    } catch {
      setMessage('无法载入库存导入向导。请重新打开工作台并重试。');
    } finally {
      loadingImport = false;
    }
  });

  presetSelect.addEventListener('change', () => {
    const value = presetSelect.value;
    if (!isPresetId(value)) return;
    applyPreset(value);
  });

  byId<HTMLButtonElement>('btn-reset-layout').addEventListener('click', () => {
    resetLayout();
  });

  searchToggle.addEventListener('click', () => {
    if (!compactSearchOpen) searchOpener = searchToggle;
    setSidebar(compactLayout.matches ? compactSearchOpen : !preferences().searchCollapsed);
  });
  searchClose.addEventListener('click', () => setSidebar(true));
  compactLayout.addEventListener('change', () => {
    const focusWasInRail = searchPanel.contains(document.activeElement);
    compactSearchOpen = false;
    applySearchState();
    if (focusWasInRail && (compactLayout.matches || preferences().searchCollapsed)) searchToggle.focus();
  });

  autoUnit.addEventListener('change', () => {
    setAutoUnit(autoUnit.checked);
  });

  reactionInput.addEventListener('input', () => {
    setReactionName(reactionInput.value);
  });

  document.addEventListener('pointerdown', (event) => {
    if (!panelOpen) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (panel.contains(target) || columnsButton.contains(target)) return;
    closePanel();
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && panelOpen) {
      closePanel();
      columnsButton.focus();
    } else if (event.key === 'Escape' && compactSearchOpen && !document.querySelector('dialog:modal')) {
      setSidebar(true);
    }
  });

  window.addEventListener('resize', () => {
    if (panelOpen) positionPanel();
  });

  window.addEventListener('labstoich:preferences-restored', applySearchState);
  applySearchState();
  renderStatus();
}
