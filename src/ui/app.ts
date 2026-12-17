/**
 * LabStoich v2.0 外壳编排器：
 * - 统一顶栏 5 槽位 + 2 列「工具箱」菜单 + 浅/深/跟随系统主题切换
 * - 40px 台账工具头（基准摘要、列管理、舒适/紧凑密度切换）
 * - 右侧分段上下文检查器（[ 试剂详情 | 库存检索 | 反应库位 ]）与 4 档响应式抽屉互斥
 * - 底部 32px 状态栏与可展开异常诊断坞
 */

import {
  addRow,
  findRow,
  resetLayout,
  setAutoUnit,
  setMessage,
  setMode,
  setReactionName,
  state,
  subscribe,
  undoDelete,
} from './model';
import type { Change } from './model';
import { calculateWorkbench, densityFor } from './calculation';
import type { DoseChoice } from './dose-menu';
import { mountSearch } from './search';
import { renderColumnsPanel } from './columns';
import { applySelection, focusRowField, mountTable, refreshComputed, renderTable } from './table';
import { mountInspector } from './inspector';
import { mountMwPredict } from './mw-predict';
import { mountIssueBar } from './issue-bar';
import type { IssueTargetField } from './issue-bar';
import { preferences, setSearchCollapsed } from './preferences';
import { selectRow, selectedRowId, subscribeSelection } from './selection';
import { amountQuantity, massQuantity, quantityText, volumeQuantity } from './format';
import { mountReactionLocations } from './reaction-locations';
import { workbenchDatabaseName } from './import/access';
import {
  getDensityPreference,
  initViewTheme,
  resolvedTheme,
  subscribeViewTheme,
  themeLabel,
  toggleDensityPreference,
  toggleThemePreference,
} from './theme';

type InspectorTab = 'detail' | 'single' | 'batch';

function byId<T extends HTMLElement>(id: string): T {
  const element = document.getElementById(id);
  if (!element) throw new Error(`缺少页面元素 #${id}`);
  return element as T;
}

export function initWorkbench(inventoryWriteBlock: () => string | null, editorBlocked: () => boolean = () => false): void {
  initViewTheme();

  const tableHost = byId<HTMLElement>('table-host');
  const tableWrap = byId<HTMLElement>('table-wrap');
  const dropLine = byId<HTMLElement>('drop-line');
  const panel = byId<HTMLElement>('column-panel');
  const columnsButton = byId<HTMLButtonElement>('btn-columns');
  const autoUnit = byId<HTMLInputElement>('auto-unit');
  const messageField = byId<HTMLElement>('message');
  const rowSummary = byId<HTMLElement>('row-summary');
  const topUndoButton = byId<HTMLButtonElement>('btn-undo-delete-top');
  const reactionInput = byId<HTMLInputElement>('reaction-name');
  const summaryBaseName = byId<HTMLElement>('summary-base-name');
  const summaryBaseMeta = byId<HTMLElement>('summary-base-meta');
  const summaryIssuesValue = byId<HTMLElement>('summary-issues-value');
  const issueDockButton = byId<HTMLButtonElement>('btn-toggle-issues');
  const issueDrawer = byId<HTMLElement>('issue-drawer');
  const detailPanel = byId<HTMLElement>('detail-panel');
  const searchHost = byId<HTMLElement>('search-host');
  const reactionLocationsPanel = byId<HTMLElement>('reaction-locations');
  const searchPanel = byId<HTMLElement>('search-panel');
  const searchToggle = byId<HTMLButtonElement>('btn-toggle-search');
  const searchClose = byId<HTMLButtonElement>('btn-close-search');
  const detailTab = byId<HTMLButtonElement>('inspector-tab-detail');
  const singleTab = byId<HTMLButtonElement>('inventory-single-mode');
  const batchTab = byId<HTMLButtonElement>('inventory-batch-mode');
  const projectPanel = byId<HTMLElement>('project-panel');
  const projectToggle = byId<HTMLButtonElement>('toggle-project-panel');
  const drawerScrim = byId<HTMLElement>('drawer-scrim');
  const themeToggle = byId<HTMLButtonElement>('btn-theme-toggle');
  const densityToggle = byId<HTMLButtonElement>('btn-density-toggle');
  const toolboxMenu = document.getElementById('toolbox-menu') as HTMLDetailsElement | null;

  const compactInspector = window.matchMedia('(max-width: 1119px)');
  const compactProject = window.matchMedia('(max-width: 1439px)');
  let compactSearchOpen = false;
  let searchOpener: HTMLElement = searchToggle;
  let activeTab: InspectorTab = 'detail';
  let panelOpen = false;

  reactionInput.value = state.reactionName;

  /* ------------------------------------------------------------------------
     1. 顶栏统一「工具箱 ▾」菜单
     ------------------------------------------------------------------------ */
  const closeToolbox = (): void => { toolboxMenu?.removeAttribute('open'); };
  toolboxMenu?.addEventListener('click', (event) => {
    const target = event.target as HTMLElement;
    const item = target.closest<HTMLElement>('.menu-item');
    if (!item) return;
    const proxy = item.closest<HTMLButtonElement>('[data-toolbox-proxy]');
    if (proxy) {
      const targetId = proxy.dataset['toolboxProxy'];
      closeToolbox();
      if (targetId) document.getElementById(targetId)?.click();
      return;
    }
    closeToolbox();
  });
  document.addEventListener('click', (event) => {
    if (toolboxMenu?.open && !toolboxMenu.contains(event.target as Node)) closeToolbox();
  });

  /* ------------------------------------------------------------------------
     2. 浅色 ↔ 深色双态主题与表格密度控制
     ------------------------------------------------------------------------ */
  function renderViewThemeControls(): void {
    const mode = resolvedTheme();
    const iconId = mode === 'dark' ? '#i-moon' : '#i-sun';
    const label = themeLabel(mode);
    const nextLabel = mode === 'dark' ? '浅色模式' : '深色模式';
    themeToggle.innerHTML = `<svg class="icon" aria-hidden="true"><use href="${iconId}" /></svg>`;
    themeToggle.title = `${label}（点击切换为${nextLabel}）`;
    themeToggle.setAttribute('aria-label', `主题：${label}，点击切换为${nextLabel}`);

    const compact = getDensityPreference() === 'compact';
    densityToggle.setAttribute('aria-pressed', String(compact));
    const span = densityToggle.querySelector('span');
    if (span) span.textContent = compact ? '紧凑' : '舒适';
    densityToggle.title = compact ? '当前：紧凑行高 (38px)，点击切换为舒适 (48px)' : '当前：舒适行高 (48px)，点击切换为紧凑 (38px)';
    if (panelOpen) renderColumnsPanel(panel, closePanel);
  }

  themeToggle.addEventListener('click', () => {
    const next = toggleThemePreference();
    setMessage(`已切换至${themeLabel(next)}。`);
  });

  densityToggle.addEventListener('click', () => {
    const next = toggleDensityPreference();
    setMessage(next === 'compact' ? '表格已切换为紧凑密度（38px）。' : '表格已切换为舒适密度（48px）。');
  });

  subscribeViewTheme(renderViewThemeControls);
  renderViewThemeControls();

  /* ------------------------------------------------------------------------
     3. 响应式抽屉互斥与遮罩
     ------------------------------------------------------------------------ */
  function inspectorVisible(): boolean {
    return compactInspector.matches ? compactSearchOpen : !preferences().searchCollapsed;
  }

  function updateDrawerScrim(): void {
    const floatingRight = compactInspector.matches && compactSearchOpen;
    const floatingLeft = compactProject.matches && !projectPanel.hidden;
    drawerScrim.hidden = !(floatingRight || floatingLeft);
  }

  function closeFloatingProjectIfNeeded(): void {
    if (compactProject.matches && !projectPanel.hidden) {
      projectToggle.click();
    }
  }

  function applySearchState(): void {
    const collapsed = !inspectorVisible();
    document.body.classList.toggle('search-closed', collapsed);
    searchToggle.setAttribute('aria-expanded', String(!collapsed));
    searchToggle.setAttribute('aria-label', collapsed ? '展开右侧检查器' : '收起右侧检查器');
    searchToggle.title = collapsed ? '展开右侧检查器' : '收起右侧检查器';
    searchToggle.dataset['collapsed'] = String(collapsed);
    updateDrawerScrim();
  }

  function setSidebar(collapsed: boolean, restoreFocus = true): void {
    if (compactInspector.matches) {
      if (compactSearchOpen === !collapsed) return;
      if (!collapsed) closeFloatingProjectIfNeeded();
      compactSearchOpen = !collapsed;
      applySearchState();
      if (!collapsed) searchClose.focus();
      else if (restoreFocus) searchOpener.focus();
      return;
    }
    if (preferences().searchCollapsed !== collapsed) setSearchCollapsed(collapsed);
    applySearchState();
  }

  // 当左侧项目树在窄屏展开为悬浮抽屉时，自动收起右侧悬浮检查器避免互相重叠。
  const projectObserver = new MutationObserver(() => {
    if (compactInspector.matches && compactSearchOpen && !projectPanel.hidden) {
      compactSearchOpen = false;
      applySearchState();
    } else {
      updateDrawerScrim();
    }
  });
  projectObserver.observe(projectPanel, { attributes: true, attributeFilter: ['hidden'] });

  drawerScrim.addEventListener('click', () => {
    if (compactInspector.matches && compactSearchOpen) setSidebar(true);
    closeFloatingProjectIfNeeded();
  });

  /* ------------------------------------------------------------------------
     4. 右侧分段上下文检查器（[ 试剂详情 | 库存检索 | 反应库位 ]）
     ------------------------------------------------------------------------ */
  function setInspectorTab(tab: InspectorTab): void {
    activeTab = tab;
    detailPanel.hidden = tab !== 'detail';
    searchHost.hidden = tab !== 'single';
    reactionLocationsPanel.hidden = tab !== 'batch';
    detailTab.setAttribute('aria-pressed', String(tab === 'detail'));
    singleTab.setAttribute('aria-pressed', String(tab === 'single'));
    batchTab.setAttribute('aria-pressed', String(tab === 'batch'));
  }

  /* ------------------------------------------------------------------------
     5. 挂载表格、检索、详情、异常与反应库位
     ------------------------------------------------------------------------ */
  function openActualInInspector(rowId: string): void {
    const row = findRow(rowId);
    if (!row) return;
    selectRow(rowId);
    const detailField = row.mode === 'volume' ? 'actualVolumeUL' : 'actualMassMg';
    setSidebar(false, false);
    setInspectorTab('detail');
    const target = detailPanel.querySelector<HTMLInputElement>(`[data-detail="${detailField}"]:not(:disabled)`);
    if (target) {
      target.focus();
      target.select();
    }
  }

  function chooseDose(rowId: string, choice: DoseChoice): void {
    const row = findRow(rowId);
    if (!row) return;
    selectRow(rowId);
    if (choice === 'solution') {
      if (editorBlocked()) return;
      void import('./commercial-solution-dialog')
        .then(({ openCommercialSolution }) => {
          if (!editorBlocked() && selectedRowId() === rowId && findRow(rowId) === row) {
            openCommercialSolution(row, editorBlocked);
          }
        })
        .catch(() => setMessage('商品溶液投料未能打开，请重试。'));
      return;
    }

    setMode(rowId, choice);
    // 商品溶液按瓶签规格换算，不能引导用户用纯试剂密度代替溶液密度。
    if (choice !== 'volume' || row.solution || densityFor(row).value !== null) return;
    locateRowField(rowId, 'density');
    if (row.densitySelection.kind !== 'manual') {
      setMessage('库存密度不可用，请核对该试剂的密度来源。');
    } else if (!state.layout.visible.density) {
      setMessage('已切换为液体量取，请在「试剂详情」填写密度（g/mL）。');
    }
  }

  mountTable({ host: tableHost, wrap: tableWrap, dropLine, onOpenActualInput: openActualInInspector, chooseDose, editorBlocked });
  mountSearch(searchHost);

  function locateRowField(rowId: string, field?: IssueTargetField): void {
    if (compactInspector.matches && compactSearchOpen) setSidebar(true, false);
    const focusedInTable = focusRowField(rowId, field);
    if (focusedInTable || !field) return;

    // 精简列等布局下目标字段可能隐藏，改在「试剂详情」定位。
    const row = findRow(rowId);
    const detailField = field === 'actual'
      ? (row?.mode === 'volume' ? 'actualVolumeUL' : 'actualMassMg')
      : field;
    setSidebar(false, false);
    setInspectorTab('detail');
    const target =
      detailPanel.querySelector<HTMLElement>(`[data-detail="${CSS.escape(detailField)}"]:not(:disabled)`) ??
      (detailField === 'density' ? detailPanel.querySelector<HTMLElement>('[data-detail-density-hint]') : null) ??
      (detailField === 'purity' ? detailPanel.querySelector<HTMLElement>('[data-detail="purityKind"]') : null);
    if (target) {
      (target.closest('label') ?? target).scrollIntoView({ block: 'nearest' });
      target.focus({ preventScroll: true });
      if (target instanceof HTMLInputElement) target.select();
    } else {
      focusRowField(rowId);
    }
  }

  function locateRow(rowId: string): void {
    locateRowField(rowId);
  }

  mountInspector({ detail: detailPanel, chooseDose, editorBlocked }, locateRow);
  mountMwPredict({
    tableHost,
    tableWrap,
    detailPanel,
    databaseName: workbenchDatabaseName(),
  });

  const issueBar = mountIssueBar(
    {
      trigger: issueDockButton,
      summaryLabel: summaryIssuesValue,
      drawer: issueDrawer,
      panel: byId<HTMLElement>('issue-panel'),
    },
    (rowId, field) => {
      locateRowField(rowId, field);
    },
  );

  const reactionLocations = mountReactionLocations(
    searchPanel,
    byId<HTMLElement>('locator-top-status'),
    () => {
      setSidebar(false);
      setInspectorTab('batch');
    },
    locateRow,
  );

  // 在 mountReactionLocations 绑定完单品/批量切换后，叠加 3 段 Tab 同步逻辑。
  detailTab.addEventListener('click', () => setInspectorTab('detail'));
  singleTab.addEventListener('click', () => setInspectorTab('single'));
  batchTab.addEventListener('click', () => setInspectorTab('batch'));
  setInspectorTab('detail');

  const queryLocationsButton = byId<HTMLButtonElement>('btn-query-locations');
  queryLocationsButton.addEventListener('click', () => {
    if (!compactSearchOpen) searchOpener = queryLocationsButton;
    setSidebar(false);
    setInspectorTab('batch');
    void reactionLocations.query();
  });

  byId<HTMLButtonElement>('btn-reaction-concentration').onclick = () => {
    void import('./reaction-concentration-dialog')
      .then((m) => m.openReactionConcentration(editorBlocked))
      .catch((error) => setMessage(error instanceof Error ? error.message : String(error)));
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
    } finally {
      catalogButton.disabled = false;
    }
  };

  /* ------------------------------------------------------------------------
     6. 列管理弹层定位
     ------------------------------------------------------------------------ */
  function positionPanel(): void {
    const rect = columnsButton.getBoundingClientRect();
    const width = panel.offsetWidth || 336;
    const height = panel.offsetHeight || 420;
    const left = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 12));
    const top = Math.max(8, Math.min(rect.bottom + 6, window.innerHeight - height - 12));
    panel.style.left = `${Math.round(left)}px`;
    panel.style.top = `${Math.round(top)}px`;
  }

  function closePanel(): void {
    const restoreFocus = panel.contains(document.activeElement);
    panelOpen = false;
    panel.hidden = true;
    columnsButton.setAttribute('aria-expanded', 'false');
    if (restoreFocus) columnsButton.focus({ preventScroll: true });
  }

  function openPanel(): void {
    panelOpen = true;
    panel.hidden = false;
    renderColumnsPanel(panel, closePanel);
    positionPanel();
    columnsButton.setAttribute('aria-expanded', 'true');
    panel.querySelector<HTMLButtonElement>('[data-preset][aria-pressed="true"]')?.focus({ preventScroll: true });
  }

  /* ------------------------------------------------------------------------
     7. 状态与基准概况渲染
     ------------------------------------------------------------------------ */
  function renderStatus(): void {
    rowSummary.textContent = `${state.rows.length} 行`;
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    let baseline = null as (typeof state.rows)[number] | null;
    for (const row of state.rows) {
      if (row.id === state.baseReagentId) {
        baseline = row;
        break;
      }
    }

    messageField.textContent = state.message;
    const noUndo = state.lastDeleted === null;
    topUndoButton.hidden = noUndo;
    topUndoButton.disabled = noUndo;
    autoUnit.checked = state.autoUnit;

    if (baseline) {
      const result = results.get(baseline.id);
      const target = amountQuantity(result?.mmol ?? null);
      summaryBaseName.textContent = baseline.name.trim() === '' ? '未命名试剂' : baseline.name.trim();
      const actual = baseline.mode === 'mass'
        ? massQuantity(baseline.actualMassMg, state.autoUnit)
        : volumeQuantity(baseline.actualVolumeUL, state.autoUnit);
      const amount = target === null
        ? '有效量待确认'
        : `${state.plan?.baseline ? '计划' : '有效量'} ${quantityText(target)}`;
      summaryBaseMeta.textContent = `实际 ${quantityText(actual)} · ${amount}`;
    } else {
      summaryBaseName.textContent = '—';
      summaryBaseMeta.textContent = '尚未选择基准行';
    }
  }

  const handleUndo = (): void => {
    undoDelete();
    selectRow(selectedRowId());
  };
  topUndoButton.addEventListener('click', handleUndo);

  subscribe((change: Change) => {
    if (change.kind === 'value') refreshComputed(change.rowId);
    else if (change.kind !== 'status') {
      renderTable();
      applySelection();
    }
    if (change.kind === 'status') messageField.textContent = state.message;
    else renderStatus();
    if (panelOpen) renderColumnsPanel(panel, closePanel);
  });

  subscribeSelection(() => applySelection());

  const addReagentRow = (): void => {
    const row = addRow();
    setMessage(`已添加第 ${state.rows.length} 行。`);
    selectRow(row.id);
    window.requestAnimationFrame(() => {
      tableHost.querySelector<HTMLElement>(`[data-focus="name:${row.id}"]`)?.focus();
    });
  };

  byId<HTMLButtonElement>('btn-add-row').addEventListener('click', addReagentRow);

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
      mountImportWizard({
        inventoryWriteBlock,
        onClose: (message) => {
          if (message) setMessage(message);
          void reactionLocations.checkRevision();
        },
      });
    } catch {
      setMessage('无法载入库存导入向导。请重新打开工作台并重试。');
    } finally {
      loadingImport = false;
    }
  });

  byId<HTMLButtonElement>('btn-reset-layout').addEventListener('click', () => {
    resetLayout();
  });

  searchToggle.addEventListener('click', () => {
    if (!compactSearchOpen) searchOpener = searchToggle;
    setSidebar(compactInspector.matches ? compactSearchOpen : !preferences().searchCollapsed);
  });
  searchClose.addEventListener('click', () => setSidebar(true));

  compactInspector.addEventListener('change', () => {
    const focusWasInRail = searchPanel.contains(document.activeElement);
    compactSearchOpen = false;
    applySearchState();
    if (focusWasInRail && (compactInspector.matches || preferences().searchCollapsed)) searchToggle.focus();
  });
  compactProject.addEventListener('change', updateDrawerScrim);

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

  /* ------------------------------------------------------------------------
     8. 全局快捷键（Esc 逐层关闭 / Ctrl+K 检索 / Ctrl+L 查库位 / Alt+N 加行）
     ------------------------------------------------------------------------ */
  document.addEventListener('keydown', (event) => {
    const hasModal = Boolean(document.querySelector('dialog:modal, #import-root [role="dialog"]'));
    if (event.key === 'Escape') {
      if (document.querySelector('.ps-context-menu')) return;
      if (toolboxMenu?.open) {
        closeToolbox();
        return;
      }
      if (panelOpen) {
        closePanel();
        columnsButton.focus();
        return;
      }
      if (issueBar.isOpen() && !hasModal) {
        issueBar.setOpen(false);
        issueDockButton.focus();
        return;
      }
      if (compactSearchOpen && !hasModal) {
        setSidebar(true);
        return;
      }
      if (compactProject.matches && !projectPanel.hidden && !hasModal) {
        closeFloatingProjectIfNeeded();
      }
      return;
    }

    if (hasModal) return;

    if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey) {
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setSidebar(false);
        setInspectorTab('single');
        document.getElementById('search-input')?.focus();
      } else if (key === 'l') {
        event.preventDefault();
        setSidebar(false);
        setInspectorTab('batch');
        void reactionLocations.query();
      }
    } else if (event.altKey && !event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'n') {
      event.preventDefault();
      addReagentRow();
    }
  });

  window.addEventListener('resize', () => {
    if (panelOpen) positionPanel();
    updateDrawerScrim();
  });

  window.addEventListener('labstoich:preferences-restored', applySearchState);
  applySearchState();
  renderStatus();
  // 确保 activeTab 初始与内部 DOM 一致（避免未读变量告警并清晰同步）。
  setInspectorTab(activeTab);
}
