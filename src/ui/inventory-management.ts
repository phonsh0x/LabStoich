import type { Compound, CompoundDataField } from '../chemistry/types';
import { regulationText } from '../catalog/regulation';
import type { InventorySnapshot } from '../import/preview-types';
import { findBottleDuplicate, inventoryCsv, manualBottle, setBottleArchived, type BottleFields } from '../inventory/management';
import type { InventoryItem, InventoryPurity } from '../inventory/types';
import { createInventoryRepository } from '../storage/inventory-repository';
import { announceInventoryChange } from './inventory-events';

export function mountInventoryManagement(databaseName: string, assertWritable: () => void, writeBlock: () => string | null): void {
  const canWrite = () => writeBlock() === null;
  const open = document.querySelector<HTMLButtonElement>('#btn-manage-inventory')!;
  const dialog = document.querySelector<HTMLDialogElement>('#inventory-management')!;
  const repo = createInventoryRepository(indexedDB, databaseName);
  const query = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const button = (action: string) => query<HTMLButtonElement>('[data-manage="' + action + '"]');
  const form = query<HTMLFormElement>('#manage-form');
  const status = query('#manage-status');
  const filter = query<HTMLInputElement>('#manage-filter');
  const archived = query<HTMLInputElement>('#manage-archived');
  const list = query<HTMLSelectElement>('#manage-items');
  const identities = query<HTMLSelectElement>('#manage-compound');
  const identityFilter = query<HTMLInputElement>('#manage-compound-filter');
  const input = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  const put = (name: string, value: string | number | null | undefined) => { input(name).value = String(value ?? ''); };
  const value = (name: string) => input(name).value.trim() || null;
  const originalText = new Map<string, { displayed: string; stored: string }>();
  const preserved = (name: string) => {
    const original = originalText.get(name);
    return original && input(name).value === original.displayed ? original.stored : value(name);
  };
  let snapshot: InventorySnapshot | undefined, editing: InventoryItem | undefined, page = 0, busy = false;
  let compounds = new Map<string, Compound>();
  const pageSize = 50;

  function label(item: InventoryItem): string {
    const name = compounds.get(item.compoundId ?? '')?.preferredName ?? item.originalImportName ?? '未命名库存瓶';
    return [name, item.bottleNumber, item.location?.rawText, item.location?.room, item.location?.storage].filter(Boolean).join(' · ');
  }

  function renderList(): void {
    form.hidden = true;
    editing = undefined;
    const term = filter.value.trim().toLowerCase();
    const items = (snapshot?.items ?? []).filter(item => !!item.archived === archived.checked && label(item).toLowerCase().includes(term));
    const pages = Math.max(1, Math.ceil(items.length / pageSize));
    page = Math.min(page, pages - 1);
    list.replaceChildren(new Option(items.length ? '选择一瓶' : '没有库存记录', ''));
    for (const item of items.slice(page * pageSize, (page + 1) * pageSize)) list.add(new Option(label(item), item.inventoryItemId));
    query('#manage-page').textContent = (page + 1) + ' / ' + pages + ' · ' + items.length + ' 瓶';
    button('prev').disabled = page === 0;
    button('next').disabled = page + 1 === pages;
    button('add').disabled = !snapshot || !canWrite();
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
    form.reset();
    originalText.clear();
    form.hidden = false;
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
      scope: item?.laboratoryId, bottle: item?.bottleNumber, batch: item?.batchNumber, brand: item?.brand,
      location: item?.location?.rawText, room: item?.location?.room, storage: item?.location?.storage,
      supplier: item?.supplier, spec: item?.specification, notes: item?.notes, purityKind: purity?.kind,
      purity: purity?.kind === 'other' ? null : purity?.value,
      method: purity?.kind === 'other' ? purity.description : purity?.method,
    })) {
      put(key, stored);
      if (typeof stored === 'string') originalText.set(key, { displayed: input(key).value, stored });
    }
    query<HTMLFieldSetElement>('fieldset').disabled = !canWrite();
    query<HTMLButtonElement>('button[type=submit]').disabled = !canWrite() || !!item?.archived;
    button('archive').hidden = !item;
    button('archive').disabled = !canWrite();
    button('archive').textContent = item?.archived ? '恢复到在库' : '删除（归档）';
  }

  async function reload(): Promise<string> {
    snapshot = undefined;
    renderList();
    snapshot = await repo.getSnapshot();
    compounds = new Map(snapshot.compounds.map(compound => [compound.compoundId, compound]));
    renderList();
    return '已读取库存。';
  }

  async function perform(task: () => Promise<string>): Promise<void> {
    if (busy) return;
    busy = true;
    status.textContent = '处理中…';
    try { status.textContent = await task(); }
    catch (error) {
      const path = error instanceof Error && 'path' in error && typeof error.path === 'string' ? '（' + error.path + '）' : '';
      status.textContent = error instanceof Error ? error.message + path : '库存操作失败。';
    } finally { busy = false; }
  }

  function numeric(raw: string, label: string): number {
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw) || !Number.isFinite(Number(raw))) throw new Error(label + '须为有效数字。');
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

  function checkDuplicate(at: InventorySnapshot, item: InventoryItem, compound: Compound | null, reason: string): void {
    const duplicate = findBottleDuplicate(at, item, compound);
    if (duplicate && !reason) {
      throw new Error('疑似重复库存瓶：' + label(duplicate) + (duplicate.archived ? '（已归档）' : '') + '。如确认是独立瓶，请填写理由。');
    }
  }

  const sourceId = () => crypto.randomUUID();
  function newIdentity(name: string): Compound {
    const cas = value('cas'), mw = value('mw');
    const fields: [CompoundDataField, ...CompoundDataField[]] = ['preferredName'];
    if (cas) fields.push('cas');
    if (mw) fields.push('averageMolarMass');
    return {
      compoundId: sourceId(), preferredName: name, aliases: [], cas,
      averageMolarMass: mw ? { kind: 'average', unit: 'g/mol', value: numeric(mw, '分子量') } : null,
      chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'user-input',
      dataSources: [{ sourceId: sourceId(), kind: 'user-input', reference: '库存手工录入', fields }],
    };
  }

  async function refreshAfterWrite(revision: number, message: string): Promise<string> {
    announceInventoryChange(databaseName, revision);
    try { await reload(); return message; }
    catch { return message + '清单读取失败，请重新读取。'; }
  }

  form.onsubmit = event => {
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
        originalImportName: identity ? prior?.originalImportName ?? null : name, laboratoryId: preserved('scope'),
        bottleNumber: preserved('bottle'), batchNumber: preserved('batch'), location: Object.values(location).some(Boolean) ? location : null,
        brand: preserved('brand'), supplier: preserved('supplier'), specification: preserved('spec'), notes: preserved('notes'), purity: formPurity(),
      };
      const reason = value('reason') ?? '';
      const item = manualBottle(prior?.inventoryItemId ?? sourceId(), prior, identity?.compoundId ?? null, fields, reason, sourceId());
      checkDuplicate(at, item, identity, reason);
      const revision = await repo.writeInventory({
        expectedInventoryRevision: at.inventoryRevision,
        ...(created ? { addCompounds: [created] } : {}),
        ...(prior ? { updateItems: [item] } : { addItems: [item] }),
      });
      return refreshAfterWrite(revision, '库存瓶已保存。');
    });
  };

  button('archive').onclick = () => { void perform(async () => {
    assertWritable();
    const at = snapshot, item = editing;
    if (!at || !item) throw new Error('请先选择一瓶。');
    const retiring = !item.archived;
    if (!window.confirm(retiring ? '从在库清单删除此瓶？归档及来源可保留并恢复。' : '将此瓶恢复到在库清单？')) return '操作已取消。';
    let next = setBottleArchived(item, retiring);
    if (!retiring) {
      const compound = compounds.get(item.compoundId ?? '') ?? null;
      const reason = value('reason') ?? '';
      checkDuplicate(at, next, compound, reason);
      if (reason) next = manualBottle(next.inventoryItemId, next, next.compoundId, {}, reason, sourceId());
    }
    const revision = await repo.updateInventoryItem(next, at.inventoryRevision);
    return refreshAfterWrite(revision, retiring ? '库存瓶已归档。' : '库存瓶已恢复。');
  }); };

  button('export').onclick = () => { void perform(async () => {
    const csv = inventoryCsv(await repo.getSnapshot());
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'LabStoich-Inventory-' + new Date().toISOString().slice(0, 10) + '.csv';
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    link.click();
    return '已发起在库 CSV 下载。';
  }); };
  button('refresh').onclick = () => { void perform(reload); };
  button('close').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  button('add').onclick = () => { if (!busy) { list.value = ''; edit(); } };
  for (const [action, step] of [['prev', -1], ['next', 1]] as const) {
    button(action).onclick = () => { if (!busy) { page += step; renderList(); } };
  }
  const resetList = () => { page = 0; renderList(); };
  filter.oninput = resetList;
  archived.onchange = resetList;
  list.onchange = () => {
    const item = snapshot?.items.find(row => row.inventoryItemId === list.value);
    if (item) edit(item);
    else form.hidden = true;
  };
  identityFilter.oninput = () => renderCompounds(identities.value);
  identities.onchange = () => {
    put('name', null); put('cas', null); put('mw', null);
    renderIdentity();
  };
  open.onclick = () => {
    const block = writeBlock();
    query('#manage-boundary').textContent = block
      ? '当前为只读库存，可查看或导出。' + block
      : '删除将归档库存瓶，保留导入来源。完整备份包含归档。';
    dialog.showModal();
    void perform(reload);
  };
}
