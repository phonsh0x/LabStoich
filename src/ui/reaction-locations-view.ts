import { unconfirmedLocationSuggestions } from '../search/reaction-locator';
import type { InventoryCandidate, LocatedRow } from '../search/reaction-locator';
import type { ImportRowOrigin } from '../storage/inventory-records';
import { fieldLabel } from './import/field-labels';

export const bottlesPerPage = 6;

const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value: string | number | boolean | null | undefined): string {
  return String(value ?? '—').replace(/[&<>"']/g, (ch) => escapes[ch]!);
}

const matchLabel = { cas: 'CAS 精确一致', name: '名称精确一致', alias: '已知别名精确一致', fuzzy: '名称包含，需人工核实' } as const;

/** 展示层库位文案去重：若 rawText 已包含 room / storage 片段则不再重复拼接，零触碰底层 reaction-locator.ts。 */
export function cleanLocationText(candidate: InventoryCandidate): string | null {
  const loc = candidate.item.location;
  if (!loc) return candidate.location;
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const parts: string[] = [];
  for (const raw of [loc.rawText, loc.room, loc.storage]) {
    const seg = raw?.trim();
    if (!seg) continue;
    const nSeg = norm(seg);
    if (parts.some((existing) => norm(existing).includes(nSeg))) continue;
    parts.push(seg);
  }
  return parts.join(' · ') || candidate.location;
}

function candidateMarkup(candidate: InventoryCandidate, rowIndex: number, bottleIndex: number): string {
  const { compound, item } = candidate;
  const location = cleanLocationText(candidate);
  const name = compound?.nameZh ?? compound?.preferredName ?? item.originalImportName ?? '未命名库存瓶';
  const english = compound?.nameEn && compound.nameEn !== name ? ` · ${esc(compound.nameEn)}` : '';
  const suggestions = unconfirmedLocationSuggestions(item);
  const locationMarkup = location
    ? `<strong data-recorded-location><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg><span>${esc(location)}</span></strong>`
    : `<span class="locator-bottle-unrecorded">未记录位置</span>${suggestions.length ? `<span class="locator-warning">未确认位置建议（工作表）：${esc(suggestions.join('、'))}</span>` : ''}`;
  const description = [item.specification, item.brand].filter(Boolean).join(' · ');

  return `<details class="locator-bottle" data-locator-origin="${rowIndex}:${bottleIndex}">
    <summary>
      <div class="locator-bottle-head">
        <svg class="icon locator-bottle-caret" aria-hidden="true"><use href="#i-chevron-right"></use></svg>
        <span class="locator-bottle-title" title="${esc(name)}">${esc(name)}${english}</span>
        <button type="button" class="btn btn--small locator-fill-btn" data-fill-bottle="${rowIndex}:${bottleIndex}" title="将此瓶的瓶号与库位填入对应投料行">填入此瓶</button>
      </div>
      <div class="locator-bottle-ids">
        <span class="search-id-chip">CAS ${esc(compound?.cas)}</span>
        <span class="search-id-chip">瓶号 ${esc(item.bottleNumber)}</span>
      </div>
      <div class="locator-bottle-loc">${locationMarkup}</div>
      ${description ? `<span class="locator-meta">${esc(description)}</span>` : ''}
    </summary>
    <div class="locator-origin">
      <p>匹配依据：${matchLabel[candidate.basis]}${compound ? '' : ' · 库存瓶未关联化合物'}</p>
      ${item.laboratoryId ? `<p>实验室：${esc(item.laboratoryId)}</p>` : ''}
      ${item.batchNumber ? `<p>批号：${esc(item.batchNumber)}</p>` : ''}
      ${item.supplier ? `<p>供应商：${esc(item.supplier)}</p>` : ''}
      ${item.notes ? `<p>备注：${esc(item.notes)}</p>` : ''}
      <div data-source-records><p>正在读取原始来源…</p></div>
    </div>
  </details>`;
}

export function sourceMarkup(candidate: InventoryCandidate, sources: readonly { origin: ImportRowOrigin; fileName: string | null }[]): string {
  const fallback = sources.length === 0 ? '<p>没有原始导入行可查看。</p>' : '';
  return `<h4>库存来源</h4>${candidate.item.dataSources.map((source) => `<p>${esc(source.reference)}</p>`).join('')}${fallback}${sources
    .map(
      ({ origin, fileName }) => `
    <div class="locator-source">
      <p>${origin.entityType === 'compound' ? '化合物' : '库存瓶'} · ${esc(fileName ?? '文件名未记录')} · ${esc(origin.sheetName ?? 'CSV')} · 第 ${origin.rowNumber} 行</p>
      <ul>${origin.fields.map((field) => `<li>${esc(fieldLabel(field.target))}（第 ${field.columnIndex} 列）：${esc(field.raw)}${field.decision === 'discarded' ? '（未采纳）' : ''}</li>`).join('')}</ul>
    </div>`,
    )
    .join('')}`;
}

export function rowMarkup(result: LocatedRow, index: number, page: number): string {
  const { row, candidates, conflicts, fuzzyLimited } = result;
  const basis = candidates[0]?.basis;
  const status = basis === 'cas' ? '精确匹配' : basis === 'name' || basis === 'alias' ? '名称匹配' : basis === 'fuzzy' ? '可能匹配' : '未找到';
  const tone = basis === 'cas' ? 'exact' : basis === 'name' || basis === 'alias' ? 'name' : basis === 'fuzzy' ? 'fuzzy' : 'missing';
  const locations = [...new Set(candidates.map((candidate) => cleanLocationText(candidate)).filter((location): location is string => location !== null))];
  const start = page * bottlesPerPage;
  const bottles = candidates.slice(start, start + bottlesPerPage).map((candidate, offset) => candidateMarkup(candidate, index, start + offset)).join('');

  return `<section class="locator-group" data-location-row="${index}">
    <header>
      <div class="locator-group-title">
        <span class="locator-row-num">${index + 1}</span>
        <h3 title="${esc(row.name.trim() || '未命名试剂')}">${esc(row.name.trim() || '未命名试剂')}</h3>
      </div>
      <span class="badge locator-status-badge" data-match-status data-tone="${tone}">${status}</span>
    </header>
    <div class="locator-row-meta">
      <span data-location-dose></span>
      <button type="button" class="btn btn--ghost" data-locate-row="${index}" title="在投料表中定位该试剂行">
        <svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg><span>定位反应行</span>
      </button>
    </div>
    ${conflicts ? `<p class="locator-warning">CAS 冲突 · 已排除 ${conflicts} 瓶</p>` : ''}
    ${fuzzyLimited ? '<p class="locator-warning">模糊范围过大，部分候选未检查。可提供更完整名称或 CAS。</p>' : ''}
    ${candidates.length ? `<p class="locator-count">候选 ${candidates.length} 瓶${locations.length > 1 ? ' · 有多个可能位置' : candidates.length > 1 ? ' · 有多个候选瓶' : ''}</p>` : '<p class="locator-count">未找到库存记录</p>'}
    ${locations.length > 1 ? `<p class="locator-places">${esc(locations.slice(0, 3).join(' · '))}${locations.length > 3 ? ` 等 ${locations.length} 处` : ''}</p>` : ''}
    ${bottles ? `<div class="locator-bottles">${bottles}</div>` : ''}
    ${
      candidates.length > bottlesPerPage
        ? `<div class="locator-pager">
            <button type="button" class="btn btn--small btn--ghost" data-bottle-page="${index}:${page - 1}" ${page === 0 ? 'disabled' : ''}>上一组瓶</button>
            <span>${start + 1}–${Math.min(start + bottlesPerPage, candidates.length)} / ${candidates.length}</span>
            <button type="button" class="btn btn--small btn--ghost" data-bottle-page="${index}:${page + 1}" ${start + bottlesPerPage >= candidates.length ? 'disabled' : ''}>下一组瓶</button>
          </div>`
        : ''
    }
  </section>`;
}
