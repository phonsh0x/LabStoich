import { compoundConflicts, createCustomCompound, customEntry, customLibraryJson, isCustomCompound, parseCustomLibrary } from '../catalog/custom';
import { planCatalogFill } from '../catalog/fill';
import { loadCatalog } from '../catalog/library';
import { createCatalogSearch, type SearchOptions } from '../catalog/search';
import { regulationLabels, type CatalogEntry } from '../catalog/types';
import type { Compound } from '../chemistry/types';
import type { InventorySnapshot } from '../import/preview-types';
import type { InventoryItem } from '../inventory/types';
import { createInventoryRepository } from '../storage/inventory-repository';
import { announceInventoryChange } from './inventory-events';
import { findRow, setMessage, updateRow } from './model';
import { selectedRowId } from './selection';

export function mountCompoundLibrary(databaseName: string, writeBlock: () => string | null): () => void {
  const dialog = document.querySelector<HTMLDialogElement>('#compound-library')!;
  const library = loadCatalog(), repo = createInventoryRepository(indexedDB, databaseName);
  const query = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const button = (action: string) => query<HTMLButtonElement>('[data-catalog="' + action + '"]');
  const input = (name: string) => query<HTMLInputElement>('#catalog-' + name);
  const select = (name: string) => query<HTMLSelectElement>('#catalog-' + name);
  const categories = select('category'), regulations = select('regulation'), results = select('results'), bottles = select('bottles');
  const form = query<HTMLFormElement>('#catalog-custom'), status = query('#catalog-status'), detail = query('#catalog-detail');
  let snapshot: InventorySnapshot | undefined, editing: Compound | undefined, pending: readonly Compound[] | undefined;
  let entries = new Map<string, CatalogEntry>(), search = createCatalogSearch([]), busy = false;
  const builtins = library.entries.map(entry => entry.compound);
  const current = () => entries.get(results.value);
  const bottle = () => snapshot?.items.find(item => item.inventoryItemId === bottles.value);
  const custom = () => snapshot?.compounds.filter(isCustomCompound) ?? [];

  regulations.replaceChildren(new Option('全部', ''), new Option('待核实', 'unverified'),
    ...Object.entries(regulationLabels).map(([key, value]) => new Option(value, key)));
  query('#catalog-version').textContent = '内置库 ' + library.manifest.catalogVersion + ' · 法规数据 ' + library.manifest.regulationVersion;

  function guard(): InventorySnapshot {
    const block = writeBlock();
    if (block) throw new Error(block);
    if (!snapshot) throw new Error('库存未读取完成。请重新打开化合物库。');
    return snapshot;
  }

  const setStatus = (text: string) => { status.textContent = text; };
  async function run(task: () => Promise<void> | void): Promise<void> {
    if (busy) return;
    busy = true;
    setStatus('');
    try { await task(); }
    catch (error) { setStatus(error instanceof Error ? error.message : '操作失败'); }
    finally { busy = false; }
  }

  function location(item: InventoryItem): string {
    return item.location?.rawText ?? [item.location?.room, item.location?.storage].filter(Boolean).join(' · ');
  }

  function renderBottleActions(): void {
    const record = current(), item = bottle(), blocked = !!writeBlock();
    button('link').disabled = !record || !item || item.compoundId !== null || blocked;
    button('unlink').disabled = !item || item.compoundId !== record?.compound.compoundId || blocked;
    button('fill-bottle').disabled = !item || item.compoundId !== record?.compound.compoundId || record.record?.form.kind === 'solution';
  }

  function renderDetail(): void {
    const entry = current(), previousBottle = bottles.value;
    detail.replaceChildren();
    input('density').checked = false;
    query('#catalog-density-label').hidden = !entry?.record?.density;
    button('fill').disabled = !entry || entry.record?.form.kind === 'solution';
    button('edit').disabled = button('remove').disabled = !entry || !isCustomCompound(entry.compound) || !!writeBlock();
    bottles.replaceChildren(new Option('请选择库存瓶', ''));
    if (entry) {
      const { compound, record } = entry;
      const activeItems = (snapshot?.items ?? []).filter(item => !item.archived);
      const linked = activeItems.filter(item => item.compoundId === compound.compoundId);
      const line = (text: string) => {
        const p = document.createElement('p');
        p.textContent = text;
        detail.append(p);
      };
      line([compound.nameZh, compound.nameEn, compound.abbreviation, compound.cas, compound.molecularFormula,
        compound.averageMolarMass?.value == null ? '平均摩尔质量未核实' : compound.averageMolarMass.value + ' g/mol',
        record?.physicalState, compound.chemicalForm.saltForm, compound.chemicalForm.hydrationState, record?.form.solvate,
        record?.form.stereochemistry, record?.form.concentration ? record.form.concentration.value + ' ' + record.form.concentration.unit : null,
        ...entry.categories].filter(Boolean).join(' · '));
      if (record?.density) {
        const density = record.density;
        line('参考密度 ' + density.value + ' g/mL · ' + density.temperatureC + ' °C · ' + density.condition);
      }
      if (record?.form.kind === 'solution') line('商品溶液请按实测浓度或试剂标签手工录入投料参数。');
      line(linked.length + ' 瓶已关联' + (linked.length ? ' · ' + [...new Set(linked.map(location).filter(Boolean))].slice(0, 10).join('、') : ''));
      line('安全识别辅助。未覆盖的分类仍待核实。');
      for (const row of entry.regulations) {
        line([regulationLabels[row.kind], row.classification, row.condition, row.authority, row.edition,
          row.region, row.verifiedOn, row.source, row.evidence].filter(Boolean).join(' · '));
      }
      const sources = document.createElement('details'), title = document.createElement('summary'), list = document.createElement('ul');
      title.textContent = '查看字段来源与许可';
      const addSource = (text: string) => {
        const element = document.createElement('li');
        element.textContent = text;
        list.append(element);
      };
      if (record) {
        for (const item of record.sources) addSource([item.fields.join(', '), item.provider, item.record, item.licence, item.verifiedOn, item.url].join(' · '));
      } else for (const item of compound.dataSources) addSource(item.fields.join(', ') + ' · ' + item.reference);
      sources.append(title, list);
      detail.append(sources);
      const term = input('bottle-query').value.trim().toLowerCase();
      const candidates = [...linked, ...activeItems.filter(item => item.compoundId === null)];
      for (const item of candidates.filter(item => [item.originalImportName, item.bottleNumber, location(item)]
        .some(text => text?.toLowerCase().includes(term)) || !term).slice(0, 80)) {
        bottles.add(new Option([item.compoundId ? '已关联' : '未关联', item.originalImportName ?? compound.preferredName,
          item.bottleNumber, location(item) || '位置未确认'].filter(Boolean).join(' · '), item.inventoryItemId));
      }
      if (Array.from(bottles.options).some(option => option.value === previousBottle)) bottles.value = previousBottle;
    }
    renderBottleActions();
  }

  function renderResults(preferred = results.value): void {
    const options: SearchOptions = {
      tolerance: Number(input('tolerance').value),
      ...(categories.value ? { category: categories.value } : {}),
      ...(regulations.value ? { regulation: regulations.value as NonNullable<SearchOptions['regulation']> } : {}),
    };
    const matches = search(input('query').value, options);
    results.replaceChildren(...matches.map(match => {
      const { compound } = match.entry;
      const mw = compound.averageMolarMass?.value;
      const tags = [...new Set(match.entry.regulations.map(item => regulationLabels[item.kind]))];
      return new Option([compound.preferredName, compound.nameEn, compound.abbreviation, compound.cas, mw ? mw + ' g/mol' : null,
        match.difference === undefined ? match.reason : '偏差 ' + match.difference.toFixed(3), ...tags].filter(Boolean).join(' · '), compound.compoundId);
    }));
    results.value = matches.some(match => match.entry.compound.compoundId === preferred) ? preferred : matches[0]?.entry.compound.compoundId ?? '';
    query('#catalog-match-count').textContent = matches.length + ' 个候选。请核对盐型、水合状态和身份后选择。';
    renderDetail();
  }

  async function reload(preferred?: string): Promise<void> {
    let problem: unknown;
    try { snapshot = await repo.getSnapshot(); }
    catch (error) { snapshot = undefined; problem = error; }
    const all = [...library.entries, ...custom().map(customEntry)];
    entries = new Map(all.map(entry => [entry.compound.compoundId, entry]));
    search = createCatalogSearch(all);
    const category = categories.value;
    categories.replaceChildren(new Option('全部', ''), ...[...new Set(all.flatMap(entry => entry.categories))].sort().map(value => new Option(value, value)));
    categories.value = Array.from(categories.options).some(option => option.value === category) ? category : '';
    renderResults(preferred);
    if (problem) throw new Error('库存与自定义库读取失败，当前显示内置化合物。');
  }

  async function changed(revision: number, message: string, preferred?: string): Promise<void> {
    announceInventoryChange(databaseName, revision);
    pending = undefined;
    button('commit-import').disabled = true;
    form.hidden = true;
    try { await reload(preferred); setStatus(message); }
    catch { snapshot = undefined; setStatus(message + ' 清单读取失败，请关闭后重新打开。'); }
  }

  function fill(fromBottle: boolean): void {
    const rowId = selectedRowId(), row = rowId ? findRow(rowId) : undefined;
    const entry = current(), item = fromBottle ? bottle() : undefined;
    if (!row || !entry || (fromBottle && item?.compoundId !== entry.compound.compoundId)) throw new Error('请先选择投料行、化合物或关联瓶。');
    const { patch, changes } = planCatalogFill(row, entry, input('density').checked,
      item ? { id: item.inventoryItemId, number: item.bottleNumber ?? null } : undefined);
    const description = '将「' + entry.compound.preferredName + '」填入「' + (row.name || '未命名投料行') + '」？\n' + changes.join('\n');
    if (!window.confirm(description)) return;
    updateRow(row.id, patch);
    dialog.close();
    setMessage('已填充化合物身份与投料参数，纯度、当量和实际输入已保留。');
  }

  async function link(unlink: boolean): Promise<void> {
    const at = guard(), entry = current(), item = bottle();
    if (!entry || !item || item.archived || (unlink ? item.compoundId !== entry.compound.compoundId : item.compoundId !== null)) {
      throw new Error('请选择符合条件的库存瓶。');
    }
    const compound = entry.compound;
    if (!window.confirm((unlink ? '解除库存瓶的关联' : '确认将所选库存瓶关联为「' + compound.preferredName + '」') + '？')) return;
    const stored = at.compounds.find(value => value.compoundId === compound.compoundId);
    const name = item.originalImportName ?? (unlink ? stored?.preferredName ?? compound.preferredName : null);
    const next: InventoryItem = { ...item, compoundId: unlink ? null : compound.compoundId,
      originalImportName: name, dataSources: [...item.dataSources, { sourceId: crypto.randomUUID(), kind: 'user-input',
        reference: unlink ? '手工解除身份关联' : '手工确认化合物身份', fields: ['compoundId', 'originalImportName'] }] };
    const revision = await repo.writeInventory({ expectedInventoryRevision: at.inventoryRevision,
      ...(!unlink && !stored ? { addCompounds: [compound] } : {}), updateItems: [next] });
    await changed(revision, unlink ? '已解除库存关联。' : '已关联库存瓶。', compound.compoundId);
  }

  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  function edit(value?: Compound): void {
    guard();
    editing = value;
    form.reset();
    const values = { nameZh: value?.nameZh ?? '', nameEn: value?.nameEn ?? '', abbreviation: value?.abbreviation ?? '',
      aliases: value?.aliases.join('\n') ?? '', categories: value?.catalogCategories?.join('\n') ?? '',
      cas: value?.cas ?? '', formula: value?.molecularFormula ?? '', mw: value?.averageMolarMass?.value?.toString() ?? '',
      salt: value?.chemicalForm.saltForm ?? '', hydrate: value?.chemicalForm.hydrationState ?? '',
      reference: value?.dataSources.find(source => source.kind === 'user-input')?.reference ?? '' };
    for (const [name, text] of Object.entries(values)) field(name).value = text;
    form.hidden = false;
    field('nameZh').focus();
  }

  form.onsubmit = event => {
    event.preventDefault();
    void run(async () => {
      const at = guard(), value = (name: string) => field(name).value;
      const next = createCustomCompound({ nameZh: value('nameZh'), nameEn: value('nameEn'), abbreviation: value('abbreviation'),
        aliases: value('aliases').split('\n'), categories: value('categories').split('\n'), cas: value('cas'),
        formula: value('formula'), mw: value('mw'), salt: value('salt'), hydrate: value('hydrate'), reference: value('reference') }, editing);
      if (editing && at.items.some(item => item.compoundId === editing?.compoundId)
        && (next.cas !== editing.cas || next.molecularFormula !== editing.molecularFormula
          || JSON.stringify(next.chemicalForm) !== JSON.stringify(editing.chemicalForm)
          || next.averageMolarMass?.value !== editing.averageMolarMass?.value)) throw new Error('该身份仍被库存引用，请先解除关联后再修改物性和身份。');
      const errors = compoundConflicts([...builtins, ...at.compounds], [next]);
      if (errors.length && !window.confirm(errors.join('\n') + '\n保留独立的自定义记录？')) return;
      const revision = editing ? await repo.updateCompound(next, at.inventoryRevision) : await repo.addCompound(next, at.inventoryRevision);
      input('query').value = next.preferredName;
      categories.value = regulations.value = '';
      await changed(revision, '已保存自定义化合物。', next.compoundId);
    });
  };

  function action(name: string, callback: () => Promise<void> | void) {
    button(name).onclick = () => { void run(callback); };
  }
  action('fill', () => fill(false));
  action('fill-bottle', () => fill(true));
  action('link', () => link(false));
  action('unlink', () => link(true));
  action('new', () => edit());
  action('edit', () => { const value = current()?.compound; if (value && isCustomCompound(value)) edit(value); });
  action('remove', async () => {
    const at = guard(), value = current()?.compound;
    if (!value || !isCustomCompound(value) || !window.confirm('删除当前自定义化合物？')) return;
    const revision = await repo.deleteCompound(value.compoundId, at.inventoryRevision);
    await changed(revision, '已删除自定义化合物。');
  });
  action('export', () => {
    const uri = URL.createObjectURL(new Blob([customLibraryJson(custom())], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = uri; anchor.download = 'LabStoich-CustomCompounds.json'; anchor.click();
    setTimeout(() => URL.revokeObjectURL(uri), 1000);
  });
  input('import').onchange = () => {
    const file = input('import').files?.[0];
    input('import').value = '';
    pending = undefined;
    button('commit-import').disabled = true;
    if (!file) return;
    void run(async () => {
      const at = guard();
      if (file.size > 4 * 1024 * 1024) throw new Error('自定义化合物文件超过 4 MiB');
      const records = parseCustomLibrary(await file.text());
      const known = new Set(at.compounds.map(value => value.compoundId));
      const ids = records.filter(value => known.has(value.compoundId)).map(value => value.preferredName + ' 的 ID 已存在');
      const errors = [...ids, ...compoundConflicts([...builtins, ...at.compounds], records)];
      if (errors.length) throw new Error('未导入。发现 ' + errors.length + ' 项冲突：' + errors.slice(0, 8).join('；'));
      pending = records;
      button('commit-import').disabled = false;
      setStatus('待导入 ' + records.length + ' 条：' + records.slice(0, 6).map(value => value.preferredName).join('、') + '。确认后一次提交。');
    });
  };
  action('commit-import', async () => {
    const at = guard();
    if (!pending) return;
    const revision = await repo.writeInventory({ expectedInventoryRevision: at.inventoryRevision, addCompounds: pending });
    await changed(revision, '自定义库已导入。');
  });
  action('cancel-form', () => { form.hidden = true; });
  button('close').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  input('query').oninput = input('tolerance').oninput = categories.onchange = regulations.onchange = () => renderResults();
  results.onchange = input('bottle-query').oninput = renderDetail;
  bottles.onchange = renderBottleActions;
  return () => {
    form.hidden = true;
    pending = undefined;
    button('commit-import').disabled = true;
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : undefined;
    input('query').value = row?.name ?? '';
    query('#catalog-target').textContent = '填充目标 · ' + (row?.name || '未命名投料行');
    input('bottle-query').value = '';
    button('new').disabled = input('import').disabled = !!writeBlock();
    dialog.showModal();
    void run(async () => {
      await reload();
      const block = writeBlock();
      if (block) setStatus(block);
    });
  };
}
