import { unconfirmedLocationSuggestions } from '../search/reaction-locator';
import type { InventoryCandidate, LocatedRow } from '../search/reaction-locator';
import type { ImportRowOrigin } from '../storage/inventory-records';
import { fieldLabel } from './import/field-labels';

export const bottlesPerPage = 6;

const escapes: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value: string | number | boolean | null | undefined): string {
  return String(value ?? '—').replace(/[&<>"']/g, ch => escapes[ch]!);
}

const matchLabel = { cas: 'CAS 精确一致', name: '名称精确一致', alias: '已知别名精确一致', fuzzy: '名称包含，需人工核实' } as const;

function candidateMarkup(candidate: InventoryCandidate, rowIndex: number, bottleIndex: number): string {
  const { compound, item, location } = candidate;
  const name = compound?.nameZh ?? compound?.preferredName ?? item.originalImportName ?? '未命名库存瓶';
  const english = compound?.nameEn && compound.nameEn !== name ? ` · ${esc(compound.nameEn)}` : '';
  const suggestions = unconfirmedLocationSuggestions(item);
  const locationMarkup = location ? `<strong data-recorded-location>${esc(location)}</strong>`
    : `<span>未记录位置</span>${suggestions.length ? `<span class="locator-warning">未确认位置建议（工作表）：${esc(suggestions.join('、'))}</span>` : ''}`;
  const description = [item.specification, item.brand].filter(Boolean).join(' · ');
  return `<details class="locator-bottle" data-locator-origin="${rowIndex}:${bottleIndex}">
    <summary><span class="locator-bottle-title">${esc(name)}${english}</span>
      <span class="locator-meta">CAS ${esc(compound?.cas)} · 瓶号 ${esc(item.bottleNumber)}</span>
      ${locationMarkup}${description ? `<span class="locator-meta">${esc(description)}</span>` : ''}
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
  return `<h4>库存来源</h4>${candidate.item.dataSources.map(source => `<p>${esc(source.reference)}</p>`).join('')}${fallback}${sources.map(({ origin, fileName }) => `
    <div class="locator-source">
      <p>${origin.entityType === 'compound' ? '化合物' : '库存瓶'} · ${esc(fileName ?? '文件名未记录')} · ${esc(origin.sheetName ?? 'CSV')} · 第 ${origin.rowNumber} 行</p>
      <ul>${origin.fields.map(field => `<li>${esc(fieldLabel(field.target))}（第 ${field.columnIndex} 列）：${esc(field.raw)}${field.decision === 'discarded' ? '（未采纳）' : ''}</li>`).join('')}</ul>
    </div>`).join('')}`;
}

export function rowMarkup(result: LocatedRow, index: number, page: number): string {
  const { row, candidates, conflicts, fuzzyLimited } = result;
  const basis = candidates[0]?.basis;
  const status = basis === 'cas' ? '精确匹配' : basis === 'name' || basis === 'alias' ? '名称匹配' : basis === 'fuzzy' ? '可能匹配' : '未找到';
  const locations = [...new Set(candidates.map(candidate => candidate.location).filter(location => location !== null))];
  const start = page * bottlesPerPage;
  return `<section class="locator-group" data-location-row="${index}">
    <header><h3>${index + 1}. ${esc(row.name.trim() || '未命名试剂')}</h3><span class="badge" data-match-status>${status}</span></header>
    <div class="locator-row-meta"><span data-location-dose></span><button type="button" class="btn btn--small btn--ghost" data-locate-row="${index}">定位反应行</button></div>
    ${conflicts ? `<p class="locator-warning">CAS 冲突 · 已排除 ${conflicts} 瓶</p>` : ''}
    ${fuzzyLimited ? '<p class="locator-warning">模糊范围过大，部分候选未检查。可提供更完整名称或 CAS。</p>' : ''}
    ${candidates.length ? `<p class="locator-count">候选 ${candidates.length} 瓶${locations.length > 1 ? ' · 有多个可能位置' : candidates.length > 1 ? ' · 有多个候选瓶' : ''}</p>` : '<p class="locator-count">未找到库存记录</p>'}
    ${locations.length > 1 ? `<p class="locator-places">${esc(locations.slice(0, 3).join(' · '))}${locations.length > 3 ? ` 等 ${locations.length} 处` : ''}</p>` : ''}
    ${candidates.slice(start, start + bottlesPerPage).map((candidate, offset) => candidateMarkup(candidate, index, start + offset)).join('')}
    ${candidates.length > bottlesPerPage ? `<div class="locator-pager">
      <button type="button" class="btn btn--small" data-bottle-page="${index}:${page - 1}" ${page === 0 ? 'disabled' : ''}>上一组瓶</button>
      <span>${start + 1}–${Math.min(start + bottlesPerPage, candidates.length)} / ${candidates.length}</span>
      <button type="button" class="btn btn--small" data-bottle-page="${index}:${page + 1}" ${start + bottlesPerPage >= candidates.length ? 'disabled' : ''}>下一组瓶</button>
    </div>` : ''}
  </section>`;
}
