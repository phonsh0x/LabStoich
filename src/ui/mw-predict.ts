/**
 * 分子量（MW）与试剂名称（Name）前缀实时预测浮层：
 * - 接入主投料台账 MW 框（input[data-field="mw"]）、右侧试剂详情 MW 框（input[data-detail="mw"]）
 *   以及主投料台账试剂名称框（input[data-field="name"]）
 * - 首屏零加载：仅在首次聚焦或输入时通过动态 import() 懒加载 1,888 内置库与自定义化合物
 * - 复用 src/catalog/fill.ts 的 planCatalogFill 与 model.ts 的 updateRow/setMessage 回填路径
 * - 浮层挂载于 document.body（position: fixed），默认不选中任何项（activeIndex = -1），不劫持手输 Enter/Tab 与中文输入法
 */

import type { CatalogEntry } from '../catalog/types';
import type { planCatalogFill as PlanCatalogFill } from '../catalog/fill';
import { createInventoryRepository } from '../storage/inventory-repository';
import { onInventoryChange } from './inventory-events';
import { findRow, setMessage, updateRow } from './model';
import type { ReagentRow } from './model';
import { selectedRowId } from './selection';

const MW_PREFIX_RE = /^\d+(\.\d*)?$/;
const CJK_RE = /[\u3400-\u9fff]/;
export const MW_PREDICT_MAX_ITEMS = 10;

export interface MwCandidateItem {
  readonly entry: CatalogEntry;
  readonly mw: number;
  readonly mwText: string;
  readonly mwFixed2: string;
  readonly name: string;
  readonly nameEn: string | null;
  readonly cas: string | null;
  readonly formula: string | null;
  readonly isCustom: boolean;
}

export interface MwPrefixMatch {
  readonly item: MwCandidateItem;
  readonly matchedText: string;
  readonly prefixLength: number;
  readonly exact: boolean;
}

export interface MwPrefixResult {
  readonly prefix: string;
  readonly total: number;
  readonly matches: readonly MwPrefixMatch[];
}

export interface NameCandidateItem {
  readonly entry: CatalogEntry;
  readonly name: string;
  readonly nameEn: string | null;
  readonly abbreviation: string | null;
  readonly abbreviationNormalized: string;
  readonly aliases: readonly string[];
  readonly cas: string | null;
  readonly casNormalized: string;
  readonly formula: string | null;
  readonly mw: number | null;
  readonly densityValue: number | null;
  readonly isCustom: boolean;
  readonly searchNames: readonly string[];
}

export interface NameQueryMatch {
  readonly item: NameCandidateItem;
  readonly rank: number;
  readonly matchedLabel: string;
}

export interface NameQueryResult {
  readonly query: string;
  readonly total: number;
  readonly matches: readonly NameQueryMatch[];
}

export interface MwPredictRefs {
  readonly tableHost: HTMLElement;
  readonly tableWrap: HTMLElement;
  readonly detailPanel: HTMLElement;
  readonly databaseName: string;
}

interface ActiveTarget {
  readonly input: HTMLInputElement;
  readonly rowId: string;
  readonly source: 'table' | 'detail';
  readonly mode: 'mw' | 'name';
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

/** 校验并归一化分子量前缀；空值或非合法数字前缀返回 null（不触发预测）。 */
export function normalizeMwPrefix(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || !MW_PREFIX_RE.test(trimmed)) return null;
  return trimmed;
}

/** 将化合物目录条目转为轻量分子量索引项，自动过滤商品溶液及缺少有效分子量的条目。 */
export function buildMwIndex(entries: readonly CatalogEntry[], customCheck?: (entry: CatalogEntry) => boolean): readonly MwCandidateItem[] {
  const items: MwCandidateItem[] = [];
  for (const entry of entries) {
    if (entry.record?.form.kind === 'solution') continue;
    const mw = entry.compound.averageMolarMass?.value;
    if (mw === undefined || mw === null || !Number.isFinite(mw) || mw <= 0) continue;
    items.push({
      entry,
      mw,
      mwText: String(mw),
      mwFixed2: mw.toFixed(2),
      name: entry.compound.preferredName,
      nameEn: entry.compound.nameEn ?? null,
      cas: entry.compound.cas ?? null,
      formula: entry.compound.molecularFormula ?? null,
      isCustom: customCheck ? customCheck(entry) : !entry.record,
    });
  }
  items.sort((a, b) => a.mw - b.mw || a.entry.compound.compoundId.localeCompare(b.entry.compound.compoundId));
  return items;
}

/**
 * 纯函数：按分子量前缀筛选候选化合物。
 * - 同时匹配标准数值字符串（如 256 / 256.4 / 180.156）与两位小数展示（如 256.00 / 256.40 / 180.16）
 * - 精确匹配优先，其次按分子量升序与 compoundId 字典序稳定排列
 * - 最多返回 limit 条（默认 10），同时返回总匹配数 total 供底部提示展示
 */
export function matchMwPrefix(
  items: readonly MwCandidateItem[],
  rawInput: string,
  limit = MW_PREDICT_MAX_ITEMS,
): MwPrefixResult | null {
  const prefix = normalizeMwPrefix(rawInput);
  if (prefix === null) return null;
  const maxItems = Math.max(1, Math.floor(limit));
  const matched: MwPrefixMatch[] = [];

  for (const item of items) {
    let matchedText: string | null = null;
    if (item.mwText.startsWith(prefix)) matchedText = item.mwText;
    else if (item.mwFixed2.startsWith(prefix)) matchedText = item.mwFixed2;
    if (matchedText === null) continue;
    const exact = item.mwText === prefix || item.mwFixed2 === prefix;
    matched.push({ item, matchedText, prefixLength: prefix.length, exact });
  }

  matched.sort(
    (a, b) =>
      Number(b.exact) - Number(a.exact) ||
      a.item.mw - b.item.mw ||
      a.item.entry.compound.compoundId.localeCompare(b.item.entry.compound.compoundId),
  );

  return {
    prefix,
    total: matched.length,
    matches: matched.slice(0, maxItems),
  };
}

function normalizeLookupText(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFKC')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/[‐‑‒–—−]/g, '-');
}

/** 归一化名称/简称/CAS 联想词；空串返回 null。 */
export function normalizeNameQuery(raw: string): string | null {
  const term = normalizeLookupText(raw).slice(0, 120);
  return term === '' ? null : term;
}

/** 判断化合物条目参考密度是否可无冲突地自动带入当前投料行。 */
export function canUseCatalogDensity(row: Pick<ReagentRow, 'temp'>, entry: CatalogEntry): boolean {
  if (entry.record?.form.kind === 'solution') return false;
  const density = entry.record?.density;
  if (!density) return false;
  const hasEvidence = entry.record?.sources.some((source) => source.fields.includes('density')) ?? false;
  if (!hasEvidence) return false;
  if (row.temp !== null && Math.abs(row.temp - density.temperatureC) > 1e-6) return false;
  return true;
}

/** 构建名称/简称/别名/CAS 联想索引，自动过滤商品溶液条目。 */
export function buildNameIndex(
  entries: readonly CatalogEntry[],
  customCheck?: (entry: CatalogEntry) => boolean,
): readonly NameCandidateItem[] {
  const items: NameCandidateItem[] = [];
  for (const entry of entries) {
    if (entry.record?.form.kind === 'solution') continue;
    const { compound, record } = entry;
    const rawNames = [
      compound.preferredName,
      compound.nameZh,
      compound.nameEn,
      compound.abbreviation,
      ...compound.aliases,
    ];
    const searchNames = [...new Set(rawNames.map(normalizeLookupText).filter(Boolean))];
    const casNormalized = normalizeLookupText(compound.cas);
    if (searchNames.length === 0 && !casNormalized) continue;
    const mwVal = compound.averageMolarMass?.value;
    items.push({
      entry,
      name: compound.preferredName,
      nameEn: compound.nameEn ?? null,
      abbreviation: compound.abbreviation ?? null,
      abbreviationNormalized: normalizeLookupText(compound.abbreviation),
      aliases: compound.aliases,
      cas: compound.cas ?? null,
      casNormalized,
      formula: compound.molecularFormula ?? null,
      mw: mwVal !== undefined && mwVal !== null && Number.isFinite(mwVal) && mwVal > 0 ? mwVal : null,
      densityValue: record?.density?.value ?? null,
      isCustom: customCheck ? customCheck(entry) : !entry.record,
      searchNames,
    });
  }
  items.sort((a, b) => a.entry.compound.compoundId.localeCompare(b.entry.compound.compoundId));
  return items;
}

/**
 * 纯函数：按简称、中英文名、别名或 CAS 匹配化合物候选。
 * 优先级：精确 CAS / 名称 / 简称 / 别名 > CAS / 简称前缀 > 名称 / 别名 / 英文名前缀 > 包含匹配。
 */
export function matchNameQuery(
  items: readonly NameCandidateItem[],
  rawInput: string,
  limit = MW_PREDICT_MAX_ITEMS,
): NameQueryResult | null {
  const term = normalizeNameQuery(rawInput);
  if (term === null) return null;
  const maxItems = Math.max(1, Math.floor(limit));
  const allowContains = term.length >= 2 || CJK_RE.test(term);
  const matched: NameQueryMatch[] = [];

  for (const item of items) {
    let rank = -1;
    let matchedLabel = '';

    if (item.casNormalized && term === item.casNormalized) {
      rank = 0;
      matchedLabel = item.casNormalized;
    } else {
      const exactName = item.searchNames.find((name) => name === term);
      if (exactName) {
        rank = 0;
        matchedLabel = exactName;
      } else if (item.casNormalized && term.length >= 2 && item.casNormalized.startsWith(term)) {
        rank = 1;
        matchedLabel = item.casNormalized;
      } else if (item.abbreviationNormalized && item.abbreviationNormalized.startsWith(term)) {
        rank = 1;
        matchedLabel = item.abbreviationNormalized;
      } else {
        const prefixName = item.searchNames.find((name) => name.startsWith(term));
        if (prefixName) {
          rank = 2;
          matchedLabel = prefixName;
        } else if (allowContains) {
          const containsName = item.searchNames.find((name) => name.includes(term));
          if (containsName) {
            rank = 3;
            matchedLabel = containsName;
          } else if (item.casNormalized && item.casNormalized.includes(term)) {
            rank = 3;
            matchedLabel = item.casNormalized;
          }
        }
      }
    }

    if (rank >= 0) matched.push({ item, rank, matchedLabel });
  }

  matched.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.matchedLabel.length - b.matchedLabel.length ||
      a.item.name.length - b.item.name.length ||
      a.item.entry.compound.compoundId.localeCompare(b.item.entry.compound.compoundId),
  );

  return {
    query: term,
    total: matched.length,
    matches: matched.slice(0, maxItems),
  };
}

export function mountMwPredict(refs: MwPredictRefs): () => void {
  const existing = document.getElementById('mw-predict-popover');
  existing?.remove();

  const popover = document.createElement('div');
  popover.id = 'mw-predict-popover';
  popover.className = 'mw-predict-popover';
  popover.setAttribute('role', 'listbox');
  popover.setAttribute('aria-label', '化合物联想候选');
  popover.hidden = true;
  document.body.append(popover);

  let builtinItems: readonly MwCandidateItem[] | null = null;
  let builtinNameItems: readonly NameCandidateItem[] | null = null;
  let allItems: readonly MwCandidateItem[] = [];
  let allNameItems: readonly NameCandidateItem[] = [];
  let customDirty = true;
  let loadPromise: Promise<{ mw: readonly MwCandidateItem[]; name: readonly NameCandidateItem[] }> | null = null;
  let fillPlanner: typeof PlanCatalogFill | null = null;
  let isCustomFn: ((compound: CatalogEntry['compound']) => boolean) | null = null;
  let customEntryFn: ((compound: CatalogEntry['compound']) => CatalogEntry) | null = null;
  let unsubInventory: (() => void) | null = null;

  let activeTarget: ActiveTarget | null = null;
  let currentEntries: readonly CatalogEntry[] = [];
  let activeIndex = -1;
  let suppressUntil = 0;
  let querySeq = 0;
  let isComposing = false;

  function suppressFocusReopen(): void {
    suppressUntil = performance.now() + 180;
  }

  async function ensureIndex(): Promise<{ mw: readonly MwCandidateItem[]; name: readonly NameCandidateItem[] }> {
    if (builtinItems !== null && builtinNameItems !== null && !customDirty) {
      return { mw: allItems, name: allNameItems };
    }
    if (loadPromise) return loadPromise;

    loadPromise = (async () => {
      if (builtinItems === null || builtinNameItems === null) {
        const [libraryMod, customMod, fillMod] = await Promise.all([
          import('../catalog/library'),
          import('../catalog/custom'),
          import('../catalog/fill'),
        ]);
        isCustomFn = customMod.isCustomCompound;
        customEntryFn = customMod.customEntry;
        fillPlanner = fillMod.planCatalogFill;
        const builtinCatalog = libraryMod.loadCatalog().entries;
        builtinItems = buildMwIndex(builtinCatalog, () => false);
        builtinNameItems = buildNameIndex(builtinCatalog, () => false);
        if (!unsubInventory) {
          unsubInventory = onInventoryChange(refs.databaseName, () => {
            customDirty = true;
          });
        }
      }

      let customEntries: CatalogEntry[] = [];
      if (typeof indexedDB !== 'undefined' && isCustomFn && customEntryFn) {
        try {
          const repo = createInventoryRepository(indexedDB, refs.databaseName);
          const snapshot = await repo.getSnapshot();
          customEntries = snapshot.compounds.filter(isCustomFn).map(customEntryFn);
        } catch {
          customEntries = [];
        }
      }

      const customMwItems = customEntries.length > 0 ? buildMwIndex(customEntries, () => true) : [];
      if (customMwItems.length === 0) {
        allItems = builtinItems;
      } else {
        allItems = [...builtinItems, ...customMwItems].sort(
          (a, b) => a.mw - b.mw || a.entry.compound.compoundId.localeCompare(b.entry.compound.compoundId),
        );
      }

      const customNameItems = customEntries.length > 0 ? buildNameIndex(customEntries, () => true) : [];
      if (customNameItems.length === 0) {
        allNameItems = builtinNameItems;
      } else {
        allNameItems = [...builtinNameItems, ...customNameItems].sort((a, b) =>
          a.entry.compound.compoundId.localeCompare(b.entry.compound.compoundId),
        );
      }

      customDirty = false;
      return { mw: allItems, name: allNameItems };
    })();

    try {
      return await loadPromise;
    } finally {
      loadPromise = null;
    }
  }

  function resolveTarget(node: EventTarget | null): ActiveTarget | null {
    if (!(node instanceof HTMLInputElement) || node.disabled) return null;
    if (refs.tableHost.contains(node)) {
      const field = node.dataset['field'];
      const rowId = node.dataset['row'];
      if (rowId && (field === 'mw' || field === 'name')) {
        return { input: node, rowId, source: 'table', mode: field };
      }
    }
    if (refs.detailPanel.contains(node) && node.dataset['detail'] === 'mw') {
      const rowId = selectedRowId();
      return rowId ? { input: node, rowId, source: 'detail', mode: 'mw' } : null;
    }
    return null;
  }

  function clearInputAria(input: HTMLInputElement | null): void {
    if (!input) return;
    input.removeAttribute('aria-activedescendant');
    input.removeAttribute('aria-controls');
    input.setAttribute('aria-expanded', 'false');
  }

  function closePopup(): void {
    if (activeTarget) clearInputAria(activeTarget.input);
    activeTarget = null;
    currentEntries = [];
    activeIndex = -1;
    popover.hidden = true;
    popover.innerHTML = '';
    delete popover.dataset['mode'];
  }

  function positionPopup(input: HTMLInputElement): void {
    const rect = input.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) {
      closePopup();
      return;
    }
    const margin = 8;
    const gap = 4;
    const width = Math.min(352, Math.max(288, Math.round(rect.width)), window.innerWidth - margin * 2);
    popover.style.width = `${width}px`;

    const left = Math.max(margin, Math.min(rect.left, window.innerWidth - width - margin));
    const popHeight = Math.min(popover.scrollHeight || 320, 360);
    const spaceBelow = window.innerHeight - rect.bottom - margin - gap;
    const spaceAbove = rect.top - margin - gap;
    const openUp = spaceBelow < Math.min(popHeight, 220) && spaceAbove > spaceBelow;

    const maxAvail = Math.max(120, Math.floor(openUp ? spaceAbove : spaceBelow));
    const listEl = popover.querySelector<HTMLElement>('.mw-predict-list');
    if (listEl) listEl.style.maxHeight = `${Math.max(88, maxAvail - 34)}px`;

    const finalHeight = popover.offsetHeight || Math.min(popHeight, maxAvail);
    const top = openUp
      ? Math.max(margin, rect.top - finalHeight - gap)
      : Math.min(window.innerHeight - finalHeight - margin, rect.bottom + gap);

    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
    popover.dataset['placement'] = openUp ? 'top' : 'bottom';
  }

  function updateActiveOption(): void {
    const options = popover.querySelectorAll<HTMLElement>('[data-mw-index]');
    let activeEl: HTMLElement | null = null;
    options.forEach((el, idx) => {
      const selected = idx === activeIndex;
      el.classList.toggle('is-active', selected);
      el.setAttribute('aria-selected', String(selected));
      if (selected) activeEl = el;
    });
    if (activeTarget) {
      if (activeEl) {
        const id = (activeEl as HTMLElement).id;
        activeTarget.input.setAttribute('aria-activedescendant', id);
        (activeEl as HTMLElement).scrollIntoView({ block: 'nearest' });
      } else {
        activeTarget.input.removeAttribute('aria-activedescendant');
      }
    }
  }

  function renderPopup(target: ActiveTarget, result: MwPrefixResult): void {
    if (result.total === 0 || result.matches.length === 0) {
      closePopup();
      return;
    }

    activeTarget = target;
    currentEntries = result.matches.map((match) => match.item.entry);
    activeIndex = -1;

    const listHtml = result.matches
      .map((match, idx) => {
        const { item, matchedText, prefixLength } = match;
        const head = esc(matchedText.slice(0, prefixLength));
        const tail = esc(matchedText.slice(prefixLength));
        const secondaryParts = [item.cas ? `CAS ${item.cas}` : null, item.formula].filter(Boolean);
        const secondary = secondaryParts.join(' · ') || item.nameEn || '—';
        const customTag = item.isCustom ? '<span class="mw-predict-custom">自定义</span>' : '';
        return `<button type="button" id="mw-predict-opt-${idx}" class="mw-predict-item" role="option" aria-selected="false" data-mw-index="${idx}">
          <span class="mw-predict-mw"><mark class="mw-predict-hl">${head}</mark>${tail}</span>
          <span class="mw-predict-main">
            <span class="mw-predict-title-row">
              <span class="mw-predict-name" title="${esc(item.name)}">${esc(item.name)}</span>
              ${customTag}
            </span>
            <span class="mw-predict-meta" title="${esc(secondary)}">${esc(secondary)}</span>
          </span>
        </button>`;
      })
      .join('');

    popover.dataset['mode'] = 'mw';
    popover.setAttribute('aria-label', '分子量匹配化合物候选');
    popover.innerHTML = `<div class="mw-predict-list">${listHtml}</div>
      <div class="mw-predict-foot">共 ${result.total} 项匹配，继续输入缩小范围</div>`;
    popover.hidden = false;
    target.input.setAttribute('aria-controls', popover.id);
    target.input.setAttribute('aria-expanded', 'true');
    target.input.removeAttribute('aria-activedescendant');
    positionPopup(target.input);
  }

  function renderNamePopup(target: ActiveTarget, result: NameQueryResult): void {
    if (result.total === 0 || result.matches.length === 0) {
      closePopup();
      return;
    }

    activeTarget = target;
    currentEntries = result.matches.map((match) => match.item.entry);
    activeIndex = -1;

    const listHtml = result.matches
      .map((match, idx) => {
        const { item } = match;
        const mwLabel = item.mw !== null ? String(item.mw) : '—';
        const secondaryParts = [
          item.abbreviation,
          item.cas ? `CAS ${item.cas}` : null,
          item.densityValue !== null ? `${item.densityValue} g/mL` : null,
          item.formula,
        ].filter(Boolean);
        const secondary = secondaryParts.join(' · ') || item.nameEn || '—';
        const customTag = item.isCustom ? '<span class="mw-predict-custom">自定义</span>' : '';
        return `<button type="button" id="mw-predict-opt-${idx}" class="mw-predict-item" role="option" aria-selected="false" data-mw-index="${idx}">
          <span class="mw-predict-mw">${esc(mwLabel)}</span>
          <span class="mw-predict-main">
            <span class="mw-predict-title-row">
              <span class="mw-predict-name" title="${esc(item.name)}">${esc(item.name)}</span>
              ${customTag}
            </span>
            <span class="mw-predict-meta" title="${esc(secondary)}">${esc(secondary)}</span>
          </span>
        </button>`;
      })
      .join('');

    popover.dataset['mode'] = 'name';
    popover.setAttribute('aria-label', '试剂名称匹配化合物候选');
    popover.innerHTML = `<div class="mw-predict-list">${listHtml}</div>
      <div class="mw-predict-foot">共 ${result.total} 项匹配，点击或方向键选填（含参考密度）</div>`;
    popover.hidden = false;
    target.input.setAttribute('aria-controls', popover.id);
    target.input.setAttribute('aria-expanded', 'true');
    target.input.removeAttribute('aria-activedescendant');
    positionPopup(target.input);
  }

  function applyCandidate(target: ActiveTarget, entry: CatalogEntry): void {
    const row = findRow(target.rowId);
    if (!row || !fillPlanner) {
      closePopup();
      return;
    }
    try {
      const useDensity = target.mode === 'name' && canUseCatalogDensity(row, entry);
      const { patch } = fillPlanner(row, entry, useDensity);
      suppressFocusReopen();
      closePopup();
      updateRow(row.id, patch);
      if (target.mode === 'name') {
        const densityNote = useDensity && entry.record?.density ? `（含参考密度 ${entry.record.density.value} g/mL）` : '';
        setMessage(`已填入「${entry.compound.preferredName}」${densityNote}，纯度、当量和实际输入已保留。`);
      } else {
        setMessage(`已按分子量填入「${entry.compound.preferredName}」，纯度、当量和实际输入已保留。`);
      }
      if (target.source === 'detail') {
        window.requestAnimationFrame(() => {
          suppressFocusReopen();
          const detailMw = refs.detailPanel.querySelector<HTMLInputElement>('input[data-detail="mw"]');
          detailMw?.focus({ preventScroll: true });
        });
      }
    } catch (error) {
      closePopup();
      setMessage(error instanceof Error ? error.message : '无法回填所选化合物。');
    }
  }

  async function refreshPrediction(target: ActiveTarget): Promise<void> {
    const seq = ++querySeq;
    const valid = target.mode === 'name'
      ? normalizeNameQuery(target.input.value) !== null
      : normalizeMwPrefix(target.input.value) !== null;
    if (!valid) {
      closePopup();
      return;
    }
    try {
      // 内置库随应用从本机加载，系统联网状态无法判断回环服务是否可用。
      const index = await ensureIndex();
      if (seq !== querySeq) return;
      if (!target.input.isConnected || document.activeElement !== target.input) {
        closePopup();
        return;
      }
      if (target.mode === 'name') {
        const latest = matchNameQuery(index.name, target.input.value, MW_PREDICT_MAX_ITEMS);
        if (!latest || latest.total === 0) {
          closePopup();
          return;
        }
        renderNamePopup(target, latest);
        return;
      }
      const latest = matchMwPrefix(index.mw, target.input.value, MW_PREDICT_MAX_ITEMS);
      if (!latest || latest.total === 0) {
        closePopup();
        return;
      }
      renderPopup(target, latest);
    } catch {
      if (seq !== querySeq || document.activeElement !== target.input) return;
      closePopup();
      setMessage('本地化合物库加载失败，请检查本机服务后重试。已有输入已保留。');
    }
  }

  function onFocusIn(event: FocusEvent): void {
    const target = resolveTarget(event.target);
    if (!target) return;
    // 名称框会自动聚焦，等用户实际输入再加载。MW 框聚焦时预载本地索引。
    if (target.mode !== 'mw') return;
    if (performance.now() < suppressUntil) return;
    void ensureIndex().catch(() => {});
  }

  function onCompositionStart(event: CompositionEvent): void {
    if (resolveTarget(event.target)) isComposing = true;
  }

  function onCompositionEnd(event: CompositionEvent): void {
    isComposing = false;
    const target = resolveTarget(event.target);
    if (!target) return;
    void refreshPrediction(target);
  }

  function onInput(event: Event): void {
    if (isComposing || (event instanceof InputEvent && event.isComposing)) return;
    const target = resolveTarget(event.target);
    if (!target) return;
    void refreshPrediction(target);
  }

  function onFocusOut(event: FocusEvent): void {
    if (!activeTarget) return;
    if (event.target !== activeTarget.input) return;
    const next = event.relatedTarget;
    if (next instanceof Node && popover.contains(next)) return;
    closePopup();
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (popover.hidden || !activeTarget) return;
    if (event.target !== activeTarget.input) return;
    if (event.isComposing || event.keyCode === 229) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePopup();
      return;
    }

    if (event.key === 'Tab') {
      closePopup();
      return;
    }

    if (event.key === 'ArrowDown') {
      if (currentEntries.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      activeIndex = activeIndex < currentEntries.length - 1 ? activeIndex + 1 : 0;
      updateActiveOption();
      return;
    }

    if (event.key === 'ArrowUp') {
      if (currentEntries.length === 0) return;
      event.preventDefault();
      event.stopPropagation();
      activeIndex = activeIndex <= 0 ? currentEntries.length - 1 : activeIndex - 1;
      updateActiveOption();
      return;
    }

    if (event.key === 'Enter') {
      if (activeIndex >= 0 && activeIndex < currentEntries.length) {
        // 仅在用户主动用上下键选中候选时确认回填，阻止原表格 Enter 跳行。
        event.preventDefault();
        event.stopPropagation();
        const selected = currentEntries[activeIndex];
        if (selected) applyCandidate(activeTarget, selected);
        return;
      }
      // 默认 activeIndex === -1：绝不劫持 Enter，收起浮层后放行原有手输与跳行行为。
      closePopup();
    }
  }

  function onPopoverMouseDown(event: MouseEvent): void {
    if (event.button !== 0) return;
    // 防止点击候选项触发输入框 blur 先行收起浮层吞掉点击。
    event.preventDefault();
    const target = event.target;
    if (!(target instanceof Element)) return;
    const option = target.closest<HTMLElement>('[data-mw-index]');
    if (!option || !activeTarget) return;
    const index = Number(option.dataset['mwIndex']);
    const selected = currentEntries[index];
    if (selected) applyCandidate(activeTarget, selected);
  }

  function onDocumentPointerDown(event: PointerEvent): void {
    if (popover.hidden) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (popover.contains(target) || activeTarget?.input.contains(target)) return;
    closePopup();
  }

  const onScrollOrResize = (): void => {
    if (!popover.hidden) closePopup();
  };

  refs.tableHost.addEventListener('focusin', onFocusIn);
  refs.tableHost.addEventListener('compositionstart', onCompositionStart);
  refs.tableHost.addEventListener('compositionend', onCompositionEnd);
  refs.tableHost.addEventListener('input', onInput);
  refs.tableHost.addEventListener('focusout', onFocusOut);
  refs.detailPanel.addEventListener('focusin', onFocusIn);
  refs.detailPanel.addEventListener('input', onInput);
  refs.detailPanel.addEventListener('focusout', onFocusOut);
  refs.tableWrap.addEventListener('scroll', onScrollOrResize, { passive: true });
  refs.detailPanel.addEventListener('scroll', onScrollOrResize, { passive: true });
  popover.addEventListener('mousedown', onPopoverMouseDown);
  document.addEventListener('keydown', onKeyDown, true);
  document.addEventListener('pointerdown', onDocumentPointerDown);
  window.addEventListener('resize', onScrollOrResize);
  window.addEventListener('scroll', onScrollOrResize, { passive: true });

  return () => {
    closePopup();
    unsubInventory?.();
    refs.tableHost.removeEventListener('focusin', onFocusIn);
    refs.tableHost.removeEventListener('compositionstart', onCompositionStart);
    refs.tableHost.removeEventListener('compositionend', onCompositionEnd);
    refs.tableHost.removeEventListener('input', onInput);
    refs.tableHost.removeEventListener('focusout', onFocusOut);
    refs.detailPanel.removeEventListener('focusin', onFocusIn);
    refs.detailPanel.removeEventListener('input', onInput);
    refs.detailPanel.removeEventListener('focusout', onFocusOut);
    refs.tableWrap.removeEventListener('scroll', onScrollOrResize);
    refs.detailPanel.removeEventListener('scroll', onScrollOrResize);
    popover.removeEventListener('mousedown', onPopoverMouseDown);
    document.removeEventListener('keydown', onKeyDown, true);
    document.removeEventListener('pointerdown', onDocumentPointerDown);
    window.removeEventListener('resize', onScrollOrResize);
    window.removeEventListener('scroll', onScrollOrResize);
    popover.remove();
  };
}
