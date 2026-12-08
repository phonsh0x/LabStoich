/**
 * 右侧库存检索栏（右侧分段检查器「库存检索」页签）。
 *
 * 数据来自正式库存库（IndexedDB 中的 compounds / inventoryItems），只读；
 * 点击“加入”把该瓶的现有字段填入一行试剂，但不建立库存密度绑定——
 * 密度绑定需要 IMPORT-001B 的密度候选确认，界面层不得自行推测。
 */

import { addRow, setMessage } from './model';
import { openImportAccess } from './import/access';
import { regulationText } from '../catalog/regulation';

interface InventoryEntry {
  readonly hazards: string;
  readonly name: string;
  readonly cas: string;
  readonly mw: number | null;
  readonly bottle: string;
  readonly location: string;
  readonly purity: number | null;
  readonly purityKind: 'mass-percent' | 'hplc-area-percent' | 'assay-percent' | 'unknown';
}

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

function locationText(item: { location?: { rawText: string | null; room: string | null; storage: string | null } | null }): string {
  const location = item.location ?? null;
  if (!location) return '';
  return location.rawText ?? [location.room, location.storage].filter(Boolean).join(' · ');
}

export function mountSearch(host: HTMLElement): void {
  host.innerHTML = `<div class="search-head">
      <div class="search-bar-row">
        <label class="search-field">
          <span class="visually-hidden">按名称、CAS、瓶号或位置检索</span>
          <svg class="icon search-field-icon" aria-hidden="true"><use href="#i-search"></use></svg>
          <input id="search-input" type="search" placeholder="搜索名称、CAS、瓶号或位置…" autocomplete="off" spellcheck="false">
          <button type="button" class="search-clear-btn" data-action="clear-search" aria-label="清空检索词" title="清空" hidden>
            <svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg>
          </button>
        </label>
        <button type="button" class="btn btn--small btn--ghost btn--icon" data-action="refresh-search" aria-label="重新读取库存" title="重新读取库存">
          <svg class="icon" aria-hidden="true"><use href="#i-refresh"></use></svg>
        </button>
      </div>
      <div class="search-meta-row">
        <span class="search-badge" id="search-count">读取中</span>
        <span class="search-hint" id="search-hint">读取正式库存中…</span>
      </div>
    </div>
    <ul id="search-results" class="search-list" aria-label="库存检索结果"></ul>
    <div class="locator-pager" data-search-pager hidden>
      <button type="button" class="btn btn--small btn--ghost btn--icon" data-search-step="-1" aria-label="上一页"><svg class="icon" aria-hidden="true"><use href="#i-chevron-right"></use></svg></button>
      <span></span>
      <button type="button" class="btn btn--small btn--ghost btn--icon" data-search-step="1" aria-label="下一页"><svg class="icon" aria-hidden="true"><use href="#i-chevron-right"></use></svg></button>
    </div>`;

  const input = host.querySelector<HTMLInputElement>('#search-input');
  const clearBtn = host.querySelector<HTMLButtonElement>('[data-action="clear-search"]');
  const list = host.querySelector<HTMLElement>('#search-results');
  const count = host.querySelector<HTMLElement>('#search-count');
  const hint = host.querySelector<HTMLElement>('#search-hint');
  const pager = host.querySelector<HTMLElement>('[data-search-pager]');
  if (!input || !clearBtn || !list || !count || !hint || !pager) return;

  let entries: InventoryEntry[] = [];
  let matches: InventoryEntry[] = [];
  let page = 0;
  const perPage = 40;
  const access = openImportAccess();
  let loadSequence = 0;
  let loadedRevision: number | null = null;

  function render(): void {
    if (loadedRevision !== null) list!.dataset.inventoryRevision = String(loadedRevision);
    else delete list!.dataset.inventoryRevision;
    const rawKeyword = input!.value.trim();
    const keyword = rawKeyword.toLowerCase();
    clearBtn!.hidden = input!.value.length === 0;

    matches = entries.filter((entry) => {
      if (!keyword) return true;
      return [entry.name, entry.cas, entry.bottle, entry.location]
        .some((value) => value.toLowerCase().includes(keyword));
    });
    const totalPages = Math.ceil(matches.length / perPage);
    page = Math.min(page, Math.max(0, totalPages - 1));
    pager!.hidden = totalPages <= 1;
    pager!.querySelector('span')!.textContent = `${page + 1} / ${totalPages}`;
    pager!.querySelector<HTMLButtonElement>('[data-search-step="-1"]')!.disabled = page === 0;
    pager!.querySelector<HTMLButtonElement>('[data-search-step="1"]')!.disabled = page + 1 >= totalPages;
    count!.textContent = keyword ? `${matches.length} / ${entries.length} 瓶` : `${entries.length} 瓶`;

    if (entries.length === 0) {
      list!.innerHTML = `<li class="search-empty">
        <div class="insp-empty-card">
          <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-box"></use></svg></span>
          <p class="insp-empty-title">本地尚无在库记录</p>
          <p class="insp-empty-desc">支持从 XLSX / CSV 批量导入台账，或在库存管理中手动维护单瓶记录。</p>
          <div class="insp-empty-actions">
            <button type="button" class="btn btn--small btn--primary" data-search-proxy="btn-import"><svg class="icon" aria-hidden="true"><use href="#i-import"></use></svg><span>导入库存</span></button>
            <button type="button" class="btn btn--small" data-search-proxy="btn-manage-inventory"><svg class="icon" aria-hidden="true"><use href="#i-box"></use></svg><span>库存管理</span></button>
          </div>
        </div>
      </li>`;
      return;
    }

    if (matches.length === 0) {
      list!.innerHTML = `<li class="search-empty">
        <div class="insp-empty-card">
          <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-search"></use></svg></span>
          <p class="insp-empty-title">未找到匹配的库存瓶</p>
          <p class="insp-empty-desc">没有包含「${esc(rawKeyword)}」的名称、CAS、瓶号或库位记录。</p>
          <div class="insp-empty-actions">
            <button type="button" class="btn btn--small" data-action="clear-search">清空筛选</button>
          </div>
        </div>
      </li>`;
      return;
    }

    list!.innerHTML = matches
      .slice(page * perPage, (page + 1) * perPage)
      .map((entry, index) => {
        const entryIndex = page * perPage + index;
        const ids = [
          entry.cas ? `<span class="search-id-chip">CAS ${esc(entry.cas)}</span>` : '',
          entry.bottle ? `<span class="search-id-chip">瓶 ${esc(entry.bottle)}</span>` : '',
        ].filter(Boolean).join('');

        const tags = [
          entry.location
            ? `<span class="search-loc-badge" title="${esc(entry.location)}"><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg><span>${esc(entry.location)}</span></span>`
            : '',
          entry.mw !== null ? `<span class="search-spec-chip">MW ${entry.mw}</span>` : '',
          entry.purity !== null ? `<span class="search-spec-chip">${entry.purity}%</span>` : '',
          entry.hazards ? `<span class="search-hazard-badge" title="${esc(entry.hazards)}">${esc(entry.hazards)}</span>` : '',
        ].filter(Boolean).join('');

        return `<li class="search-item">
          <div class="search-item-top">
            <span class="search-item-name" title="${esc(entry.name)}">${esc(entry.name)}</span>
            <button type="button" class="btn search-add-btn" data-add-entry="${entryIndex}" aria-label="把 ${esc(entry.name)} 加入投料表格">
              <svg class="icon" aria-hidden="true"><use href="#i-plus"></use></svg><span>加入</span>
            </button>
          </div>
          ${ids ? `<div class="search-item-ids">${ids}</div>` : ''}
          ${tags ? `<div class="search-item-tags">${tags}</div>` : ''}
        </li>`;
      })
      .join('');
  }

  async function load(): Promise<void> {
    const sequence = ++loadSequence;
    loadedRevision = null;
    entries = [];
    matches = [];
    list!.replaceChildren();
    pager!.hidden = true;
    count!.textContent = '读取中';
    hint!.textContent = '读取正式库存中…';
    try {
      let snapshot = await access.getSnapshot();
      while (sequence === loadSequence) {
        const revision = await access.getInventoryRevision();
        if (sequence !== loadSequence) return;
        if (revision === snapshot.inventoryRevision) break;
        snapshot = await access.getSnapshot();
      }
      if (sequence !== loadSequence) return;
      loadedRevision = snapshot.inventoryRevision;
      const compoundById = new Map(snapshot.compounds.map((compound) => [compound.compoundId, compound]));
      entries = snapshot.items.filter((item) => !item.archived).map((item) => {
        const compound = item.compoundId ? compoundById.get(item.compoundId) ?? null : null;
        const name = compound?.preferredName ?? item.originalImportName ?? '未关联化合物';
        const purity = item.purity && item.purity.kind !== 'other' ? item.purity : null;
        return {
          hazards: regulationText(item.compoundId),
          name,
          cas: compound?.cas ?? '',
          mw: compound?.averageMolarMass?.value ?? null,
          bottle: item.bottleNumber ?? '',
          location: locationText(item),
          purity: purity?.value ?? null,
          purityKind: purity ? purity.kind : 'unknown',
        };
      });
      hint!.textContent = entries.length === 0
        ? ''
        : `正式库存 · 修订 #${snapshot.inventoryRevision}`;
      hint!.title = entries.length === 0
        ? ''
        : `来自正式库存（修订 #${snapshot.inventoryRevision}）；点击加入仅复制名称与规格，密度绑定需在导入流程确认。`;
    } catch {
      if (sequence !== loadSequence) return;
      entries = [];
      hint!.textContent = '无法读取本地库存数据库';
    }
    render();
  }

  input.addEventListener('input', () => {
    page = 0;
    render();
  });

  list.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;

    const proxy = target.closest<HTMLElement>('[data-search-proxy]');
    if (proxy?.dataset['searchProxy']) {
      document.getElementById(proxy.dataset['searchProxy'])?.click();
      return;
    }

    const button = target.closest<HTMLButtonElement>('[data-add-entry]');
    if (!button) return;
    const raw = button.dataset['addEntry'];
    if (raw === undefined) return;
    const entry = matches[Number(raw)];
    if (!entry) return;
    addRow({
      name: entry.name,
      cas: entry.cas,
      mw: entry.mw,
      eq: 1,
      purity: entry.purity,
      purityKind: entry.purityKind,
      bottle: entry.bottle,
      note: entry.location,
    });
    setMessage(`已从库存加入「${entry.name}」${entry.bottle === '' ? '' : `（瓶 ${entry.bottle}）`}。`);

    // 清晰即时视觉回执
    button.classList.add('is-added');
    button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-check"></use></svg><span>已加入</span>';
    window.setTimeout(() => {
      if (!button.isConnected) return;
      button.classList.remove('is-added');
      button.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-plus"></use></svg><span>加入</span>';
    }, 950);
  });

  host.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-action="clear-search"]')) {
      input.value = '';
      page = 0;
      render();
      input.focus();
      return;
    }
    if (target.closest('[data-action="refresh-search"]')) {
      void load();
      return;
    }
    const step = target.closest<HTMLElement>('[data-search-step]')?.dataset.searchStep;
    if (step) {
      page += Number(step);
      render();
      list!.scrollTop = 0;
    }
  });

  access.watchChanges((revision) => {
    if (loadedRevision !== null && revision <= loadedRevision) return;
    void load();
  });
  void load();
}
