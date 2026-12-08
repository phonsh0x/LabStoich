import type { Compound, CompoundDataField } from '../chemistry/types';
import { regulationText } from '../catalog/regulation';
import type { InventorySnapshot } from '../import/preview-types';
import { findBottleDuplicate, inventoryCsv, manualBottle, setBottleArchived, type BottleFields } from '../inventory/management';
import type { InventoryItem, InventoryLocation, InventoryPurity } from '../inventory/types';
import { createInventoryRepository } from '../storage/inventory-repository';
import { parseNumber } from './format';
import { announceInventoryChange } from './inventory-events';
import { formDialog, value as formValue } from './project-dialog';

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** 规范去重库位文案：当 rawText 已包含 room / storage 时不再重复拼接。 */
function formatLocation(loc: InventoryLocation | null | undefined): string {
  if (!loc) return '';
  const raw = loc.rawText?.trim() || '';
  const room = loc.room?.trim() || '';
  const storage = loc.storage?.trim() || '';
  const parts: string[] = [];
  const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const pushIfNew = (seg: string) => {
    if (!seg) return;
    const nSeg = norm(seg);
    if (parts.some((existing) => norm(existing).includes(nSeg))) return;
    parts.push(seg);
  };
  pushIfNew(raw);
  pushIfNew(room);
  pushIfNew(storage);
  return parts.join(' · ');
}

export function mountInventoryManagement(databaseName: string, assertWritable: () => void, writeBlock: () => string | null): void {
  const canWrite = () => writeBlock() === null;
  const open = document.querySelector<HTMLButtonElement>('#btn-manage-inventory')!;
  const dialog = document.querySelector<HTMLDialogElement>('#inventory-management')!;
  const repo = createInventoryRepository(indexedDB, databaseName);
  const query = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const button = (action: string) => query<HTMLButtonElement>('[data-manage="' + action + '"]');
  const form = query<HTMLFormElement>('#manage-form');
  const emptyBox = query<HTMLElement>('#manage-empty');
  const status = query('#manage-status');
  const filter = query<HTMLInputElement>('#manage-filter');
  const archived = query<HTMLInputElement>('#manage-archived');
  const list = query<HTMLElement>('#manage-items');
  const identities = query<HTMLSelectElement>('#manage-compound');
  const identityFilter = query<HTMLInputElement>('#manage-compound-filter');
  const submitButton = query<HTMLButtonElement>('button[type="submit"][form="manage-form"]');
  const gateBadge = query<HTMLElement>('#manage-gate-badge');
  const boundary = query<HTMLElement>('#manage-boundary');
  const moreDetails = dialog.querySelector<HTMLDetailsElement>('#manage-more');
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const put = (name: string, val: string | number | null | undefined) => { input(name).value = String(val ?? ''); };
  const value = (name: string) => input(name).value.trim() || null;
  const originalText = new Map<string, { displayed: string; stored: string }>();
  const preserved = (name: string) => {
    const original = originalText.get(name);
    return original && input(name).value === original.displayed ? original.stored : value(name);
  };

  let snapshot: InventorySnapshot | undefined;
  let editing: InventoryItem | undefined;
  let selectedId = '';
  let page = 0;
  let busy = false;
  let compounds = new Map<string, Compound>();
  const pageSize = 50;

  function itemName(item: InventoryItem): string {
    return compounds.get(item.compoundId ?? '')?.preferredName ?? item.originalImportName ?? '未命名库存瓶';
  }

  function searchHaystack(item: InventoryItem): string {
    const cmp = compounds.get(item.compoundId ?? '');
    return [itemName(item), cmp?.cas, item.bottleNumber, formatLocation(item.location), item.brand, item.supplier]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
  }

  function label(item: InventoryItem): string {
    return [itemName(item), item.bottleNumber, formatLocation(item.location)].filter(Boolean).join(' · ');
  }

  function updateCardSelection(): void {
    for (const btn of list.querySelectorAll<HTMLButtonElement>('[data-item-id]')) {
      btn.setAttribute('aria-selected', String(btn.dataset['itemId'] === selectedId));
    }
  }

  function showEmpty(): void {
    editing = undefined;
    selectedId = '';
    form.hidden = true;
    emptyBox.hidden = false;
    submitButton.disabled = true;
    button('archive').hidden = true;
    updateCardSelection();
  }

  function renderList(autoSelectFirst = false): void {
    const term = filter.value.trim().toLowerCase();
    const items = (snapshot?.items ?? []).filter((item) => !!item.archived === archived.checked && searchHaystack(item).includes(term));
    const pages = Math.max(1, Math.ceil(items.length / pageSize));
    page = Math.min(page, pages - 1);
    const slice = items.slice(page * pageSize, (page + 1) * pageSize);

    query('#manage-page').textContent = `${page + 1} / ${pages} · ${items.length} 瓶`;
    button('prev').disabled = page === 0;
    button('next').disabled = page + 1 === pages;
    button('add').disabled = !snapshot || !canWrite();

    if (slice.length === 0) {
      list.innerHTML = `<li class="ls-card-item">
        <div class="insp-empty-card">
          <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-box"></use></svg></span>
          <p class="insp-empty-title">${archived.checked ? '暂无已归档库存瓶' : '暂无匹配库存记录'}</p>
          <p class="insp-empty-desc">${term ? '请尝试更换筛选关键词。' : '可通过导入向导批量导入，或点击右上角「新增库存瓶」。'}</p>
        </div>
      </li>`;
      showEmpty();
      return;
    }

    list.innerHTML = slice
      .map((item) => {
        const cmp = compounds.get(item.compoundId ?? '');
        const loc = formatLocation(item.location);
        const purity = item.purity && item.purity.kind !== 'other' && item.purity.value !== null ? `${item.purity.value}%` : '';
        const selected = item.inventoryItemId === selectedId;
        const meta = [
          cmp?.cas ? `<span class="search-id-chip">CAS ${esc(cmp.cas)}</span>` : '',
          item.bottleNumber ? `<span class="search-id-chip">瓶 ${esc(item.bottleNumber)}</span>` : '',
        ].filter(Boolean).join('');
        const tags = [
          loc ? `<span class="search-loc-badge"><svg class="icon" aria-hidden="true"><use href="#i-locate"></use></svg><span>${esc(loc)}</span></span>` : '',
          purity ? `<span class="search-spec-chip">${esc(purity)}</span>` : '',
          item.specification ? `<span class="search-spec-chip">${esc(item.specification)}</span>` : '',
        ].filter(Boolean).join('');

        return `<li class="ls-card-item" role="option" aria-selected="${String(selected)}">
          <button type="button" class="ls-card-btn" data-item-id="${esc(item.inventoryItemId)}" aria-selected="${String(selected)}">
            <div class="ls-card-top">
              <span class="ls-card-name" title="${esc(itemName(item))}">${esc(itemName(item))}</span>
              ${item.archived ? '<span class="badge badge--neutral">已归档</span>' : ''}
            </div>
            ${meta ? `<div class="ls-card-meta">${meta}</div>` : ''}
            ${tags ? `<div class="ls-card-tags">${tags}</div>` : ''}
          </button>
        </li>`;
      })
      .join('');

    const existingInSlice = slice.find((item) => item.inventoryItemId === selectedId);
    if (existingInSlice) {
      edit(existingInSlice);
    } else if (autoSelectFirst && slice[0]) {
      edit(slice[0]);
    } else if (!editing) {
      showEmpty();
    }
  }

  function renderCompounds(selected = ''): void {
    const term = identityFilter.value.trim().toLowerCase();
    identities.replaceChildren(new Option(editing ? '未关联' : '新增化合物', ''));
    let visible = 0;
    for (const compound of compounds.values()) {
      const text = [compound.preferredName, compound.cas].filter(Boolean).join(' · ');
      if (compound.compoundId !== selected && (visible >= 80 || !text.toLowerCase().includes(term))) continue;
      identities.add(new Option(text, compound.compoundId));
      visible++;
    }
    identities.value = selected;
  }

  function renderIdentity(): void {
    const existing = compounds.get(identities.value);
    input('name').disabled = !!existing;
    input('cas').disabled = input('mw').disabled = !!existing || !!editing;
    if (existing) {
      put('name', existing.preferredName);
      put('cas', existing.cas);
      put('mw', existing.averageMolarMass?.value);
    }
  }

  function edit(item?: InventoryItem): void {
    editing = item;
    selectedId = item?.inventoryItemId ?? '';
    form.reset();
    originalText.clear();
    if (moreDetails) moreDetails.open = false;
    form.hidden = false;
    emptyBox.hidden = true;
    updateCardSelection();

    query('#manage-hazard').textContent = item ? regulationText(item.compoundId) || '安全分类待核实' : '';
    identityFilter.value = '';
    renderCompounds(item?.compoundId ?? '');
    identities.disabled = identityFilter.disabled = !!item;
    put('name', item?.originalImportName);
    renderIdentity();
    if (!item?.compoundId && item?.originalImportName) {
      originalText.set('name', { displayed: input('name').value, stored: item.originalImportName });
    }
    const purity = item?.purity;
    for (const [key, stored] of Object.entries({
      scope: item?.laboratoryId,
      bottle: item?.bottleNumber,
      batch: item?.batchNumber,
      brand: item?.brand,
      location: item?.location?.rawText,
      room: item?.location?.room,
      storage: item?.location?.storage,
      supplier: item?.supplier,
      spec: item?.specification,
      notes: item?.notes,
      purityKind: purity?.kind,
      purity: purity?.kind === 'other' ? null : purity?.value,
      method: purity?.kind === 'other' ? purity.description : purity?.method,
    })) {
      put(key, stored);
      if (typeof stored === 'string') originalText.set(key, { displayed: input(key).value, stored });
    }
    query<HTMLFieldSetElement>('fieldset').disabled = !canWrite();
    submitButton.disabled = !canWrite() || !!item?.archived;
    button('archive').hidden = !item;
    button('archive').disabled = !canWrite();
    button('archive').textContent = item?.archived ? '恢复到在库' : '删除（归档）';
  }

  async function reload(): Promise<string> {
    snapshot = undefined;
    showEmpty();
    snapshot = await repo.getSnapshot();
    compounds = new Map(snapshot.compounds.map((compound) => [compound.compoundId, compound]));
    renderList(true);
    return `已读取本地库存（共 ${snapshot.items.length} 条记录）。`;
  }

  async function perform(task: () => Promise<string>): Promise<void> {
    if (busy) return;
    busy = true;
    status.textContent = '处理中…';
    try {
      status.textContent = await task();
    } catch (error) {
      const path = error instanceof Error && 'path' in error && typeof error.path === 'string' ? '（' + error.path + '）' : '';
      status.textContent = error instanceof Error ? error.message + path : '库存操作失败。';
    } finally {
      busy = false;
    }
  }

  function numeric(raw: string, labelText: string): number {
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw))) throw new Error(labelText + '须为有效数字。');
    return Number(raw);
  }

  function formPurity(): InventoryPurity | null {
    const kind = value('purityKind'), raw = value('purity'), method = preserved('method');
    if (!kind && !raw && !method) return null;
    if (kind === 'other' && method && !raw) return { kind, description: method };
    if (kind !== 'mass-percent' && kind !== 'hplc-area-percent' && kind !== 'assay-percent') throw new Error('请核对纯度类型、数值及方法。');
    const number = raw === null ? null : numeric(raw, '纯度');
    if (number !== null && number > 100) throw new Error('纯度须在 0 至 100 之间。');
    return { kind, value: number, unit: 'percent', method };
  }

  async function resolveDuplicateReason(at: InventorySnapshot, item: InventoryItem, compound: Compound | null): Promise<{ duplicate: InventoryItem; reason: string | null } | null> {
    const duplicate = findBottleDuplicate(at, item, compound);
    if (!duplicate) return null;
    const desc = label(duplicate) + (duplicate.archived ? '（已归档）' : '');
    const confirmed = await formDialog(
      '检测到同类库存瓶',
      [{ key: 'reason', label: '独立瓶备注（可选，默认“独立新瓶”）', value: '独立新瓶' }],
      '确认保存',
      `已有同类库存瓶：${desc}。确认作为独立新瓶保存？`,
    );
    if (!confirmed) return { duplicate, reason: null };
    return { duplicate, reason: formValue(confirmed, 'reason').trim() || '独立新瓶' };
  }

  const sourceId = () => crypto.randomUUID();
  function newIdentity(name: string): Compound {
    const cas = value('cas'), mw = value('mw');
    const fields: [CompoundDataField, ...CompoundDataField[]] = ['preferredName'];
    if (cas) fields.push('cas');
    if (mw) fields.push('averageMolarMass');
    return {
      compoundId: sourceId(),
      preferredName: name,
      aliases: [],
      cas,
      averageMolarMass: mw ? { kind: 'average', unit: 'g/mol', value: numeric(mw, '分子量') } : null,
      chemicalForm: { saltForm: null, hydrationState: null },
      verificationStatus: 'user-input',
      dataSources: [{ sourceId: sourceId(), kind: 'user-input', reference: '库存手工录入', fields }],
    };
  }

  async function refreshAfterWrite(revision: number, message: string): Promise<string> {
    announceInventoryChange(databaseName, revision);
    try {
      await reload();
      return message;
    } catch {
      return message + '清单读取失败，请重新读取。';
    }
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    void perform(async () => {
      assertWritable();
      const at = snapshot, prior = editing;
      if (!at || prior?.archived) throw new Error('请重新读取并选择在库记录。');
      const name = preserved('name');
      if (!name) throw new Error('请填写名称或关联已有化合物。');
      const linked = compounds.get(identities.value) ?? null;
      const created = prior || linked ? null : newIdentity(name);
      const identity = linked ?? created;
      const location = { rawText: preserved('location'), room: preserved('room'), storage: preserved('storage') };
      const fields: BottleFields = {
        originalImportName: identity ? prior?.originalImportName ?? null : name,
        laboratoryId: preserved('scope'),
        bottleNumber: preserved('bottle'),
        batchNumber: preserved('batch'),
        location: Object.values(location).some(Boolean) ? location : null,
        brand: preserved('brand'),
        supplier: preserved('supplier'),
        specification: preserved('spec'),
        notes: preserved('notes'),
        purity: formPurity(),
      };
      let item = manualBottle(prior?.inventoryItemId ?? sourceId(), prior, identity?.compoundId ?? null, fields, '', sourceId());
      const dup = await resolveDuplicateReason(at, item, identity);
      if (dup) {
        if (dup.reason === null) {
          return '已取消保存：疑似重复库存瓶（' + label(dup.duplicate) + (dup.duplicate.archived ? '，已归档' : '') + '）。';
        }
        item = manualBottle(prior?.inventoryItemId ?? sourceId(), prior, identity?.compoundId ?? null, fields, dup.reason, sourceId());
      }
      const revision = await repo.writeInventory({
        expectedInventoryRevision: at.inventoryRevision,
        ...(created ? { addCompounds: [created] } : {}),
        ...(prior ? { updateItems: [item] } : { addItems: [item] }),
      });
      return refreshAfterWrite(revision, '库存瓶已保存。');
    });
  };

  button('archive').onclick = () => {
    void perform(async () => {
      assertWritable();
      const at = snapshot, item = editing;
      if (!at || !item) throw new Error('请先选择一瓶。');
      const retiring = !item.archived;
      if (!window.confirm(retiring
        ? '确定将此库存瓶移入归档？删除仅移入归档并保留完整导入来源，随时可恢复，完整备份也会自动包含已归档记录。'
        : '将此瓶恢复到在库清单？')) return '操作已取消。';
      let next = setBottleArchived(item, retiring);
      if (!retiring) {
        const compound = compounds.get(item.compoundId ?? '') ?? null;
        const dup = await resolveDuplicateReason(at, next, compound);
        if (dup) {
          if (dup.reason === null) {
            return '操作已取消：疑似重复库存瓶（' + label(dup.duplicate) + (dup.duplicate.archived ? '，已归档' : '') + '）。';
          }
          next = manualBottle(next.inventoryItemId, next, next.compoundId, {}, dup.reason, sourceId());
        }
      }
      const revision = await repo.updateInventoryItem(next, at.inventoryRevision);
      return refreshAfterWrite(revision, retiring ? '库存瓶已归档。' : '库存瓶已恢复。');
    });
  };

  button('export').onclick = () => {
    void perform(async () => {
      const csv = inventoryCsv(await repo.getSnapshot());
      const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = 'LabStoich-Inventory-' + new Date().toISOString().slice(0, 10) + '.csv';
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      link.click();
      return '已发起在库 CSV 下载。';
    });
  };

  button('refresh').onclick = () => { void perform(reload); };
  button('close').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  button('add').onclick = () => {
    if (busy) return;
    edit();
    input('name').focus();
  };

  for (const [action, step] of [['prev', -1], ['next', 1]] as const) {
    button(action).onclick = () => {
      if (!busy) {
        page += step;
        renderList(true);
      }
    };
  }

  const resetList = () => {
    page = 0;
    renderList(true);
  };
  filter.oninput = resetList;
  archived.onchange = resetList;

  list.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const card = target.closest<HTMLButtonElement>('[data-item-id]');
    const id = card?.dataset['itemId'];
    if (!id) return;
    const item = snapshot?.items.find((row) => row.inventoryItemId === id);
    if (item) edit(item);
  });

  identityFilter.oninput = () => renderCompounds(identities.value);
  identities.onchange = () => {
    put('name', null);
    put('cas', null);
    put('mw', null);
    renderIdentity();
  };
  input('purity').addEventListener('input', () => {
    if (parseNumber(input('purity').value) !== null && input('purityKind').value === '') {
      input('purityKind').value = 'mass-percent';
    }
  });

  open.onclick = () => {
    const block = writeBlock();
    gateBadge.textContent = block ? '只读库存' : '可读写';
    gateBadge.className = block ? 'badge badge--warn' : 'badge badge--ok';
    boundary.hidden = !block;
    boundary.dataset['tone'] = block ? 'warn' : 'info';
    boundary.textContent = block
      ? `当前为只读库存模式（可查看或导出 CSV）：${block}`
      : '';
    dialog.showModal();
    void perform(reload);
  };
}
