import { createReactionLocator } from '../search/reaction-locator';
import type { LocatedRow, ReactionLocations } from '../search/reaction-locator';
import { calculateWorkbench } from './calculation';
import { massQuantity, quantityText, volumeQuantity } from './format';
import { openImportAccess } from './import/access';
import { findRow, setMessage, state, subscribe, updateRow } from './model';
import { bottlesPerPage, cleanLocationText, rowMarkup, sourceMarkup } from './reaction-locations-view';

const rowsPerPage = 10;
type Filter = 'all' | 'missing' | 'multiple';
type Phase = 'idle' | 'loading' | 'ready' | 'stale' | 'cancelled' | 'error';

function identityKey(): string {
  return JSON.stringify([state.reactionName, state.rows.map((row) => [row.id, row.name, row.cas, row.bottle, row.inventoryItemId])]);
}

export function mountReactionLocations(host: HTMLElement, topStatus: HTMLElement, openPanel: () => void, locateRow: (id: string) => void) {
  const panel = host.querySelector<HTMLElement>('#reaction-locations')!;
  const single = host.querySelector<HTMLElement>('#search-host')!;
  const singleButton = host.querySelector<HTMLButtonElement>('#inventory-single-mode')!;
  const batchButton = host.querySelector<HTMLButtonElement>('#inventory-batch-mode')!;
  panel.innerHTML = `<div class="locator-head">
      <div class="locator-controls">
        <label class="visually-hidden" for="locator-filter">筛选反应行</label>
        <select id="locator-filter" class="select select--small" hidden>
          <option value="all">全部试剂</option>
          <option value="missing">只看未找到</option>
          <option value="multiple">只看多候选</option>
        </select>
        <button type="button" class="btn btn--small" data-locator-action="query">
          <svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg><span>查询库位</span>
        </button>
        <button type="button" class="btn btn--small" data-locator-action="cancel" hidden>取消</button>
        <button type="button" class="btn btn--small btn--ghost" data-locator-action="clear">清除</button>
      </div>
      <div class="locator-status" role="status" id="locator-status"></div>
    </div>
    <div id="locator-results"></div>
    <div class="locator-pager" id="locator-row-pages" hidden>
      <button type="button" class="btn btn--small btn--ghost" data-locator-action="previous">上一页</button>
      <span></span>
      <button type="button" class="btn btn--small btn--ghost" data-locator-action="next">下一页</button>
    </div>`;

  const resultsHost = panel.querySelector<HTMLElement>('#locator-results')!;
  const status = panel.querySelector<HTMLElement>('#locator-status')!;
  const filterInput = panel.querySelector<HTMLSelectElement>('#locator-filter')!;
  const pager = panel.querySelector<HTMLElement>('#locator-row-pages')!;
  const cancel = panel.querySelector<HTMLButtonElement>('[data-locator-action="cancel"]')!;
  const access = openImportAccess();
  const locator = createReactionLocator(access);
  const bottlePages = new Map<string, number>();
  let result: ReactionLocations | null = null;
  let phase: Phase = 'idle';
  let identity = '';
  let filter: Filter = 'all';
  let rowPage = 0;
  let pending: AbortController | null = null;
  let fillingBottle = false;

  function mergeLocationNote(existingNote: string, location: string | null): string | undefined {
    // 只处理自动填入的独立库位字段。备注中的 A10 和 A1 不是同一个位置。
    const parts = existingNote.split('；');
    const index = parts.findIndex(part => part.startsWith('库位：'));
    if (index < 0) {
      if (!location) return undefined;
      return existingNote.trim() ? existingNote + '；库位：' + location : '库位：' + location;
    }
    if (!location) parts.splice(index, 1);
    else parts[index] = '库位：' + location;
    const next = parts.join('；');
    return next === existingNote ? undefined : next;
  }

  function fillBottleToRow(groupIndex: number, bottleIndex: number, trigger: HTMLButtonElement): void {
    const located = result?.rows[groupIndex];
    const candidate = located?.candidates[bottleIndex];
    if (!located || !candidate) return;
    const row = findRow(located.row.id);
    if (!row) return;
    const bottle = candidate.item.bottleNumber?.trim() ?? '';
    const location = cleanLocationText(candidate);
    if (!bottle && !location) {
      setMessage(`该候选瓶未记录瓶号或库位，无需回填。`);
      return;
    }
    const nextNote = mergeLocationNote(row.note, location);
    const patch: { bottle?: string; note?: string } = {};
    if (bottle) patch.bottle = bottle;
    if (nextNote !== undefined) patch.note = nextNote;
    fillingBottle = true;
    try {
      updateRow(row.id, patch);
      identity = identityKey();
    } finally {
      fillingBottle = false;
    }
    trigger.textContent = '已填入';
    trigger.classList.add('is-filled');
    const rowLabel = row.name.trim() || `第 ${groupIndex + 1} 行`;
    const parts = [bottle ? `瓶号 ${bottle}` : '', location ? `库位 ${location}` : ''].filter(Boolean).join(' · ');
    setMessage(`已将 ${parts} 填入「${rowLabel}」。`);
  }

  function mode(batch: boolean): void {
    panel.hidden = !batch;
    single.hidden = batch;
    singleButton.setAttribute('aria-pressed', String(!batch));
    batchButton.setAttribute('aria-pressed', String(batch));
  }

  function updateAmounts(): void {
    if (!result || phase !== 'ready' || panel.hidden) return;
    const rendered = resultsHost.querySelectorAll<HTMLElement>('[data-location-row]');
    if (!rendered.length) return;
    const amounts = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    const rowsById = new Map(state.rows.map((row) => [row.id, row]));
    for (const element of rendered) {
      const id = result.rows[Number(element.dataset.locationRow)]?.row.id;
      const row = id === undefined ? undefined : rowsById.get(id);
      if (!row) continue;
      const calculated = amounts.get(row.id);
      const baseline = row.id === state.baseReagentId;
      const dose = row.mode === 'mass'
        ? massQuantity(baseline ? row.actualMassMg : calculated?.massMg ?? null, state.autoUnit)
        : volumeQuantity(baseline ? row.actualVolumeUL : calculated?.volumeUL ?? null, state.autoUnit);
      const label = baseline ? '实际' : '计划';
      element.querySelector<HTMLElement>('[data-location-dose]')!.textContent = `${row.eq ?? '—'} eq · ${label} ${quantityText(dose)}`;
    }
  }

  function filtered(row: LocatedRow): boolean {
    if (filter === 'missing') return row.candidates.length === 0;
    if (filter === 'multiple') return row.candidates.length > 1;
    return true;
  }

  function render(): void {
    const ready = phase === 'ready' ? result : null;
    if (ready) resultsHost.dataset.inventoryRevision = String(ready.revision);
    else delete resultsHost.dataset.inventoryRevision;
    const total = ready?.rows.length ?? 0;
    const found = ready?.rows.filter((row) => row.candidates.length > 0).length ?? 0;
    const multiple = ready?.rows.filter((row) => row.candidates.length > 1).length ?? 0;
    const missing = total - found;

    if (ready) {
      const pills: string[] = [];
      if (ready.inventoryCount === 0) {
        pills.push('<span class="locator-stat-pill locator-stat-pill--warn">没有可查询的库存</span>');
      }
      pills.push(`<span class="locator-stat-pill">共 ${total} 行</span>`);
      pills.push(`<span class="locator-stat-pill locator-stat-pill--ok">找到 ${found} 行</span>`);
      if (multiple > 0) pills.push(`<span class="locator-stat-pill locator-stat-pill--warn">多候选 ${multiple}</span>`);
      pills.push(`<span class="locator-stat-pill locator-stat-pill--muted">未找到 ${missing}</span>`);
      status.innerHTML = pills.join(' ');
    } else {
      const messages: Record<Exclude<Phase, 'ready'>, string> = {
        idle: '按当前反应全部试剂行一键检索本地库存位置。',
        loading: '正在匹配本次反应各试剂库存位置…',
        stale: '反应试剂已变更，请点击「查询库位」刷新结果。',
        cancelled: '已取消本次库位查询。',
        error: '无法读取本地库存数据库，请重试。',
      };
      status.textContent = messages[phase as Exclude<Phase, 'ready'>];
    }

    topStatus.textContent = ready ? `${found} / ${total} 行找到` : phase === 'loading' ? '查询中…' : phase === 'stale' ? '结果已过期' : '';
    filterInput.hidden = !ready || total === 0;
    cancel.hidden = phase !== 'loading';
    resultsHost.replaceChildren();
    const groups = ready?.rows.map((row, index) => ({ row, index })).filter((group) => filtered(group.row)) ?? [];
    const pageCount = Math.ceil(groups.length / rowsPerPage);
    if (ready) {
      rowPage = Math.min(rowPage, Math.max(0, pageCount - 1));
      for (const row of ready.rows) {
        const page = bottlePages.get(row.row.id) ?? 0;
        bottlePages.set(row.row.id, Math.min(page, Math.max(0, Math.ceil(row.candidates.length / bottlesPerPage) - 1)));
      }
    }
    if (groups.length) {
      const start = rowPage * rowsPerPage;
      resultsHost.innerHTML = groups.slice(start, start + rowsPerPage).map(({ row, index }) => rowMarkup(row, index, bottlePages.get(row.row.id) ?? 0)).join('');
      updateAmounts();
    } else if (ready) {
      resultsHost.innerHTML = `<div class="insp-empty-card">
        <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg></span>
        <p class="insp-empty-title">${total ? '此筛选下没有试剂行' : '当前反应没有试剂行'}</p>
        <p class="insp-empty-desc">${total ? '切换上方筛选条件查看全部试剂匹配结果。' : '请先在投料表中添加试剂后再查询库位。'}</p>
      </div>`;
    } else if (phase === 'idle' || phase === 'stale') {
      resultsHost.innerHTML = `<div class="insp-empty-card">
        <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg></span>
        <p class="insp-empty-title">${phase === 'stale' ? '库位结果已过期' : '批量定位反应试剂'}</p>
        <p class="insp-empty-desc">${phase === 'stale' ? '投料表中的试剂或名称已变动，建议重新匹配库位。' : '按 CAS、名称与已知别名批量检索每行试剂的候选瓶号与货架位置。'}</p>
        <div class="insp-empty-actions">
          <button type="button" class="btn btn--small btn--primary" data-locator-action="query"><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg><span>立即查询</span></button>
        </div>
      </div>`;
    }
    pager.hidden = pageCount <= 1;
    pager.querySelector('span')!.textContent = `${rowPage + 1} / ${pageCount}`;
    pager.querySelector<HTMLButtonElement>('[data-locator-action="previous"]')!.disabled = rowPage === 0;
    pager.querySelector<HTMLButtonElement>('[data-locator-action="next"]')!.disabled = rowPage + 1 >= pageCount;
  }

  function reset(next: Phase): void {
    pending?.abort();
    pending = null;
    result = null;
    phase = next;
    bottlePages.clear();
    rowPage = 0;
    filterInput.value = filter = 'all';
    render();
  }

  async function query(reveal = true, preserveView = false): Promise<void> {
    if (reveal) {
      openPanel();
      mode(true);
    }
    if (preserveView) {
      pending?.abort();
      phase = 'loading';
      // 清除旧瓶及来源 DOM，保留的 result 仅用于修订核验和视图状态。
      render();
    } else reset('loading');
    identity = identityKey();
    const controller = new AbortController();
    pending = controller;
    try {
      const rows = state.rows.map(({ id, name, cas }) => ({ id, name, cas }));
      while (pending === controller) {
        const next = await locator.find(rows, controller.signal);
        if (pending !== controller) return;
        const current = await locator.getInventoryRevision();
        if (pending !== controller) return;
        // 查询期间提交的新库存必须重新读取，不能显示旧快照或复位用户条件。
        if (current !== next.revision) {
          locator.invalidate();
          continue;
        }
        result = next;
        phase = 'ready';
        break;
      }
    } catch {
      if (pending !== controller) return;
      phase = 'error';
    }
    pending = null;
    render();
  }

  async function checkRevision(): Promise<void> {
    const current = result;
    const request = pending;
    if (!current) return;
    try {
      const revision = await locator.getInventoryRevision();
      if (result !== current || pending !== request || request) return;
      if (revision !== current.revision) {
        locator.invalidate();
        await query(false, true);
      }
    } catch {
      if (result === current && pending === request && !request) reset('stale');
    }
  }

  async function showSources(details: HTMLDetailsElement): Promise<void> {
    const current = result;
    const [group, bottle] = (details.dataset.locatorOrigin ?? '').split(':').map(Number);
    if (!current || group === undefined || bottle === undefined) return;
    const candidate = current.rows[group]?.candidates[bottle];
    const target = details.querySelector<HTMLElement>('[data-source-records]');
    if (!candidate || !target) return;
    details.dataset.sourcesLoaded = 'true';
    try {
      const sources = await locator.readSources(candidate, current.revision);
      if (result !== current || !details.isConnected) return;
      if (!sources) await checkRevision();
      else target.innerHTML = sourceMarkup(candidate, sources);
    } catch {
      target.textContent = '读取来源失败，重新展开可重试。';
      delete details.dataset.sourcesLoaded;
    }
  }

  singleButton.addEventListener('click', () => mode(false));
  batchButton.addEventListener('click', () => {
    mode(true);
    updateAmounts();
    void checkRevision();
  });
  filterInput.addEventListener('change', () => {
    filter = filterInput.value as Filter;
    rowPage = 0;
    render();
  });
  panel.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>('button');
    if (!button) return;
    const { locatorAction, locateRow: index, bottlePage, fillBottle } = button.dataset;
    if (fillBottle !== undefined) {
      event.preventDefault();
      event.stopPropagation();
      const [group, bottle] = fillBottle.split(':').map(Number);
      if (group !== undefined && bottle !== undefined) fillBottleToRow(group, bottle, button);
      return;
    }
    if (locatorAction === 'query') void query();
    if (locatorAction === 'cancel') reset('cancelled');
    if (locatorAction === 'clear') reset('idle');
    if (locatorAction === 'previous' || locatorAction === 'next') {
      rowPage += locatorAction === 'next' ? 1 : -1;
      render();
    }
    if (result && index !== undefined) {
      const row = result.rows[Number(index)]?.row;
      if (row) locateRow(row.id);
    }
    if (result && bottlePage !== undefined) {
      const [group, page] = bottlePage.split(':').map(Number);
      if (group === undefined || page === undefined || page < 0 || page * bottlesPerPage >= (result.rows[group]?.candidates.length ?? 0)) return;
      bottlePages.set(result.rows[group]!.row.id, page);
      render();
    }
  });
  panel.addEventListener(
    'toggle',
    (event) => {
      const details = event.target;
      if (details instanceof HTMLDetailsElement && details.open && !details.dataset.sourcesLoaded) void showSources(details);
    },
    true,
  );
  subscribe((change) => {
    if (change.kind === 'status' || fillingBottle) return;
    if ((phase === 'ready' || phase === 'loading') && (change.kind === 'structure' || change.kind === 'value') && identity !== identityKey()) reset('stale');
    else if (change.kind !== 'layout') updateAmounts();
  });
  access.watchChanges((revision) => {
    // 事件只是提示；旧/重复通知不改变已确认快照。进行中的查询会自行重验。
    if (result && revision <= result.revision) return;
    void checkRevision();
  });
  window.addEventListener('focus', () => {
    void checkRevision();
  });
  mode(false);
  render();
  return { query, checkRevision };
}
