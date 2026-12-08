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
import { addRow, findRow, setMessage, updateRow } from './model';
import type { ReagentRow } from './model';
import { selectRow, selectedRowId } from './selection';

const MAX_RENDERED_CARDS = 120;
const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** 判断投料行是否为空白行（无试剂身份、分子量、密度、实际投料、瓶号、备注及库存/溶液关联）。 */
export function isEmptyReagentRow(row: ReagentRow): boolean {
  const hasRaw = (key: string) => (row.rawInputs[key]?.trim() ?? '') !== '';
  return (
    row.name.trim() === '' &&
    row.cas.trim() === '' &&
    row.mw === null &&
    !hasRaw('mw') &&
    row.density === null &&
    !hasRaw('density') &&
    row.actualMassMg === null &&
    !hasRaw('actualMassMg') &&
    row.actualVolumeUL === null &&
    !hasRaw('actualVolumeUL') &&
    row.bottle.trim() === '' &&
    row.note.trim() === '' &&
    row.inventoryItemId === null &&
    row.compoundReference === undefined &&
    row.solution === undefined
  );
}

/** 库条目含可溯源参考密度且与目标行无温度/形态冲突时，默认勾选参考密度。 */
export function canDefaultCatalogDensity(
  entry: CatalogEntry | undefined,
  targetRow: Pick<ReagentRow, 'temp'> | undefined,
): boolean {
  if (!entry?.record || entry.record.form.kind === 'solution') return false;
  const density = entry.record.density;
  if (!density) return false;
  const hasEvidence = entry.record.sources.some((source) => source.fields.includes('density'));
  if (!hasEvidence) return false;
  if (targetRow && targetRow.temp !== null && Math.abs(targetRow.temp - density.temperatureC) > 1e-6) return false;
  return true;
}

type SourceFilter = 'all' | 'builtin' | 'custom';

export function mountCompoundLibrary(databaseName: string, writeBlock: () => string | null): () => void {
  const dialog = document.querySelector<HTMLDialogElement>('#compound-library')!;
  const library = loadCatalog();
  const repo = createInventoryRepository(indexedDB, databaseName);
  const query = <T extends HTMLElement>(selector: string) => dialog.querySelector<T>(selector)!;
  const button = (action: string) => query<HTMLButtonElement>('[data-catalog="' + action + '"]');
  const input = (name: string) => query<HTMLInputElement>('#catalog-' + name);
  const select = (name: string) => query<HTMLSelectElement>('#catalog-' + name);
  const categories = select('category');
  const regulations = select('regulation');
  const resultsList = query<HTMLElement>('#catalog-results');
  const bottles = select('bottles');
  const form = query<HTMLFormElement>('#catalog-custom');
  const status = query('#catalog-status');
  const detail = query('#catalog-detail');

  let snapshot: InventorySnapshot | undefined;
  let editing: Compound | undefined;
  let pending: readonly Compound[] | undefined;
  let entries = new Map<string, CatalogEntry>();
  let search = createCatalogSearch([]);
  let busy = false;
  let selectedId = '';
  let lastDensityEntryId = '';
  let sourceFilter: SourceFilter = 'all';

  const builtins = library.entries.map((entry) => entry.compound);
  const current = () => entries.get(selectedId);
  const bottle = () => snapshot?.items.find((item) => item.inventoryItemId === bottles.value);
  const custom = () => snapshot?.compounds.filter(isCustomCompound) ?? [];
  const selectedEmptyRow = (): ReagentRow | undefined => {
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : undefined;
    return row && isEmptyReagentRow(row) ? row : undefined;
  };

  regulations.replaceChildren(
    new Option('全部安全标签', ''),
    new Option('待核实', 'unverified'),
    ...Object.entries(regulationLabels).map(([key, value]) => new Option(value, key)),
  );
  query('#catalog-version').textContent = `内置 ${library.entries.length.toLocaleString()} 种 · ${library.manifest.catalogVersion}`;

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
    try {
      await task();
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '操作失败');
    } finally {
      busy = false;
    }
  }

  function locationText(item: InventoryItem): string {
    const raw = item.location?.rawText?.trim() || '';
    const room = item.location?.room?.trim() || '';
    const storage = item.location?.storage?.trim() || '';
    const parts: string[] = [];
    const norm = (s: string) => s.replace(/\s+/g, '').toLowerCase();
    for (const seg of [raw, room, storage]) {
      if (!seg) continue;
      if (parts.some((existing) => norm(existing).includes(norm(seg)))) continue;
      parts.push(seg);
    }
    return parts.join(' · ');
  }

  function renderBottleActions(): void {
    const record = current(), item = bottle(), blocked = !!writeBlock();
    button('link').disabled = !record || !item || item.compoundId !== null || blocked;
    button('unlink').disabled = !item || item.compoundId !== record?.compound.compoundId || blocked;
    button('fill-bottle').disabled = !item || item.compoundId !== record?.compound.compoundId || record.record?.form.kind === 'solution';
  }

  function updateCardSelection(): void {
    for (const btn of resultsList.querySelectorAll<HTMLButtonElement>('[data-compound-id]')) {
      btn.setAttribute('aria-selected', String(btn.dataset['compoundId'] === selectedId));
    }
  }

  function renderDetail(): void {
    const entry = current(), previousBottle = bottles.value;
    const entryId = entry?.compound.compoundId ?? '';
    if (entryId !== lastDensityEntryId) {
      lastDensityEntryId = entryId;
      input('density').checked = canDefaultCatalogDensity(entry, selectedEmptyRow());
    }
    query('#catalog-density-label').hidden = !entry?.record?.density;
    button('fill').disabled = !entry || entry.record?.form.kind === 'solution';
    button('edit').disabled = button('remove').disabled = !entry || !isCustomCompound(entry.compound) || !!writeBlock();
    bottles.replaceChildren(new Option('请选择库存瓶', ''));

    if (!entry) {
      detail.innerHTML = `<div class="insp-empty-card">
        <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-book"></use></svg></span>
        <p class="insp-empty-title">请从左侧选择一个化合物</p>
        <p class="insp-empty-desc">支持按中文名、英文名、简称、CAS、分子式或平均摩尔质量离线检索 1,888 种内置化合物与自定义记录。</p>
      </div>`;
      renderBottleActions();
      return;
    }

    const { compound, record } = entry;
    const isCustom = isCustomCompound(compound);
    const activeItems = (snapshot?.items ?? []).filter((item) => !item.archived);
    const linked = activeItems.filter((item) => item.compoundId === compound.compoundId);
    const linkedLocs = [...new Set(linked.map(locationText).filter(Boolean))].slice(0, 6);

    const formDetails = [
      record?.physicalState,
      compound.chemicalForm.saltForm,
      compound.chemicalForm.hydrationState,
      record?.form.solvate,
      record?.form.stereochemistry,
      record?.form.concentration ? `${record.form.concentration.value} ${record.form.concentration.unit}` : null,
    ].filter(Boolean).join(' · ') || '常规固态/未标注';

    const densityVal = record?.density
      ? `${record.density.value} g/mL (${record.density.temperatureC} °C)`
      : '无参考密度';

    const categoryBadges = entry.categories
      .map((cat) => `<span class="search-spec-chip">${esc(cat)}</span>`)
      .join('');

    const regItems = entry.regulations
      .map((row) => {
        const text = [
          regulationLabels[row.kind],
          row.classification,
          row.condition,
          row.authority,
          row.edition,
          row.region,
          row.verifiedOn,
          row.source,
          row.evidence,
        ].filter(Boolean).join(' · ');
        return `<div class="cat-reg-item">${esc(text)}</div>`;
      })
      .join('');

    const sourceItems = record
      ? record.sources.map((item) => `<li>${esc([item.fields.join(', '), item.provider, item.record, item.licence, item.verifiedOn, item.url].filter(Boolean).join(' · '))}</li>`).join('')
      : compound.dataSources.map((item) => `<li>${esc(item.fields.join(', ') + ' · ' + item.reference)}</li>`).join('');

    detail.innerHTML = `<section class="ls-form-card" aria-label="化合物物性详情">
      <div class="cat-detail-head">
        <div class="ls-card-top">
          <h3 class="cat-detail-name">${esc(compound.preferredName)}</h3>
          ${isCustom ? '<span class="badge badge--tip">自定义</span>' : '<span class="badge badge--neutral">内置库</span>'}
        </div>
        <div class="cat-detail-sub">${esc([compound.nameEn, compound.abbreviation].filter(Boolean).join(' · ') || '—')}</div>
        ${categoryBadges ? `<div class="ls-card-tags" style="margin-top:4px">${categoryBadges}</div>` : ''}
      </div>

      <div class="cat-prop-grid">
        <div class="cat-prop-item">
          <span class="cat-prop-label">CAS 号</span>
          <span class="cat-prop-value cat-prop-value--mono">${esc(compound.cas || '未核实')}</span>
        </div>
        <div class="cat-prop-item">
          <span class="cat-prop-label">分子式</span>
          <span class="cat-prop-value cat-prop-value--mono">${esc(compound.molecularFormula || '—')}</span>
        </div>
        <div class="cat-prop-item">
          <span class="cat-prop-label">平均摩尔质量</span>
          <span class="cat-prop-value">${compound.averageMolarMass?.value != null ? `${compound.averageMolarMass.value} g/mol` : '未核实'}</span>
        </div>
        <div class="cat-prop-item">
          <span class="cat-prop-label">物理形态与盐/水合</span>
          <span class="cat-prop-value" style="font-size:12px">${esc(formDetails)}</span>
        </div>
        <div class="cat-prop-item">
          <span class="cat-prop-label">参考密度</span>
          <span class="cat-prop-value" style="font-size:12px">${esc(densityVal)}</span>
        </div>
        <div class="cat-prop-item">
          <span class="cat-prop-label">已关联库存瓶</span>
          <span class="cat-prop-value" style="font-size:12px">${linked.length} 瓶${linkedLocs.length ? ` · ${esc(linkedLocs.slice(0, 3).join('、'))}${linkedLocs.length > 3 ? ` 等 ${linkedLocs.length} 处` : ''}` : ''}</span>
        </div>
      </div>

      ${record?.density ? `<div class="detail-status-pill" data-tone="ok">参考密度条件：${esc(record.density.condition)}（${record.density.temperatureC} °C）</div>` : ''}
      ${record?.form.kind === 'solution' ? '<div class="detail-status-pill" data-tone="warn">商品溶液请按实测浓度或试剂标签在「商品溶液投料」中手工录入参数。</div>' : ''}
      ${regItems ? `<div class="cat-reg-list">${regItems}</div>` : '<div class="detail-status-pill">安全识别辅助：未覆盖的分类仍待人工核实。</div>'}

      <details class="insp-disclosure">
        <summary><svg class="icon" aria-hidden="true"><use href="#i-chevron-right"></use></svg><span>查看字段来源与许可</span></summary>
        <div class="insp-disclosure-body"><ul style="margin:0;padding-left:14px">${sourceItems}</ul></div>
      </details>
    </section>`;

    const term = input('bottle-query').value.trim().toLowerCase();
    const candidates = [...linked, ...activeItems.filter((item) => item.compoundId === null)];
    for (const item of candidates
      .filter((item) => [item.originalImportName, item.bottleNumber, locationText(item)].some((text) => text?.toLowerCase().includes(term)) || !term)
      .slice(0, 80)) {
      bottles.add(
        new Option(
          [item.compoundId ? '已关联' : '未关联', item.originalImportName ?? compound.preferredName, item.bottleNumber, locationText(item) || '位置未确认']
            .filter(Boolean)
            .join(' · '),
          item.inventoryItemId,
        ),
      );
    }
    if (Array.from(bottles.options).some((option) => option.value === previousBottle)) bottles.value = previousBottle;
    renderBottleActions();
  }

  function renderResults(preferred = selectedId): void {
    const options: SearchOptions = {
      tolerance: Number(input('tolerance').value),
      ...(categories.value ? { category: categories.value } : {}),
      ...(regulations.value ? { regulation: regulations.value as NonNullable<SearchOptions['regulation']> } : {}),
    };
    const allMatches = search(input('query').value, options).filter((match) => {
      if (sourceFilter === 'builtin') return !isCustomCompound(match.entry.compound);
      if (sourceFilter === 'custom') return isCustomCompound(match.entry.compound);
      return true;
    });

    selectedId = allMatches.some((match) => match.entry.compound.compoundId === preferred)
      ? preferred
      : allMatches[0]?.entry.compound.compoundId ?? '';

    query('#catalog-match-count').textContent = `共 ${allMatches.length} 个候选 · 请核对盐型、水合状态与身份`;

    if (allMatches.length === 0) {
      resultsList.innerHTML = `<li class="ls-card-item">
        <div class="insp-empty-card">
          <span class="insp-empty-icon"><svg class="icon" aria-hidden="true"><use href="#i-search"></use></svg></span>
          <p class="insp-empty-title">未找到匹配的化合物</p>
          <p class="insp-empty-desc">可放宽质量容差、切换分类/来源芯片，或点击右上角新增自定义化合物。</p>
        </div>
      </li>`;
      renderDetail();
      return;
    }

    const slice = allMatches.slice(0, MAX_RENDERED_CARDS);
    const cardsHtml = slice
      .map((match) => {
        const { compound } = match.entry;
        const mw = compound.averageMolarMass?.value;
        const tags = [...new Set(match.entry.regulations.map((item) => regulationLabels[item.kind]))];
        const isSelected = compound.compoundId === selectedId;
        const isCustom = isCustomCompound(compound);
        const reason = match.difference === undefined ? match.reason : `偏差 ${match.difference.toFixed(3)}`;
        const meta = [
          compound.cas ? `<span class="search-id-chip">CAS ${esc(compound.cas)}</span>` : '',
          mw != null ? `<span class="search-id-chip">MW ${mw}</span>` : '',
          reason ? `<span class="search-spec-chip">${esc(reason)}</span>` : '',
        ].filter(Boolean).join('');
        const tagChips = tags.map((tag) => `<span class="search-hazard-badge">${esc(tag)}</span>`).join('');

        return `<li class="ls-card-item" role="option" aria-selected="${String(isSelected)}">
          <button type="button" class="ls-card-btn" data-compound-id="${esc(compound.compoundId)}" aria-selected="${String(isSelected)}">
            <div class="ls-card-top">
              <span class="ls-card-name" title="${esc(compound.preferredName)}">${esc(compound.preferredName)}</span>
              ${isCustom ? '<span class="badge badge--tip">自定义</span>' : ''}
            </div>
            ${compound.nameEn ? `<span class="ls-card-en" title="${esc(compound.nameEn)}">${esc(compound.nameEn)}</span>` : ''}
            ${meta ? `<div class="ls-card-meta">${meta}</div>` : ''}
            ${tagChips ? `<div class="ls-card-tags">${tagChips}</div>` : ''}
          </button>
        </li>`;
      })
      .join('');

    const overflowNote = allMatches.length > MAX_RENDERED_CARDS
      ? `<li class="ls-list-note">已显示前 ${MAX_RENDERED_CARDS} 项（共 ${allMatches.length} 项），输入关键词可进一步精准筛选</li>`
      : '';

    resultsList.innerHTML = cardsHtml + overflowNote;
    renderDetail();
  }

  async function reload(preferred?: string): Promise<void> {
    let problem: unknown;
    try {
      snapshot = await repo.getSnapshot();
    } catch (error) {
      snapshot = undefined;
      problem = error;
    }
    const all = [...library.entries, ...custom().map(customEntry)];
    entries = new Map(all.map((entry) => [entry.compound.compoundId, entry]));
    search = createCatalogSearch(all);
    const category = categories.value;
    categories.replaceChildren(
      new Option('全部分类', ''),
      ...[...new Set(all.flatMap((entry) => entry.categories))].sort().map((value) => new Option(value, value)),
    );
    categories.value = Array.from(categories.options).some((option) => option.value === category) ? category : '';
    renderResults(preferred);
    if (problem) throw new Error('库存与自定义库读取失败，当前显示内置化合物。');
  }

  async function changed(revision: number, message: string, preferred?: string): Promise<void> {
    announceInventoryChange(databaseName, revision);
    pending = undefined;
    button('commit-import').disabled = true;
    form.hidden = true;
    try {
      await reload(preferred);
      setStatus(message);
    } catch {
      snapshot = undefined;
      setStatus(message + ' 清单读取失败，请关闭后重新打开。');
    }
  }

  function fill(fromBottle: boolean): void {
    const entry = current(), item = fromBottle ? bottle() : undefined;
    if (!entry || (fromBottle && item?.compoundId !== entry.compound.compoundId)) throw new Error('请先选择化合物或关联瓶。');
    const reusable = selectedEmptyRow();
    const useDensity = input('density').checked;
    const probeRow: ReagentRow = reusable ?? {
      id: '__probe__',
      inventoryItemId: null,
      purityKind: 'unknown',
      densitySelection: { kind: 'manual' },
      rawInputs: {},
      name: '',
      cas: '',
      mw: null,
      eq: 1,
      purity: null,
      density: null,
      temp: null,
      mode: 'mass',
      actualMassMg: null,
      actualVolumeUL: null,
      bottle: '',
      note: '',
    };
    const { patch } = planCatalogFill(
      probeRow,
      entry,
      useDensity,
      item ? { id: item.inventoryItemId, number: item.bottleNumber ?? null } : undefined,
    );
    const targetRow = reusable ?? addRow({ eq: 1 });
    updateRow(targetRow.id, patch);
    selectRow(targetRow.id);
    dialog.close();
    const densityNote = useDensity && entry.record?.density ? '（含参考密度）' : '';
    setMessage(
      reusable
        ? `已将「${entry.compound.preferredName}」填入当前空行${densityNote}。`
        : `已新增一行并加入「${entry.compound.preferredName}」${densityNote}。`,
    );
  }

  async function link(unlink: boolean): Promise<void> {
    const at = guard(), entry = current(), item = bottle();
    if (!entry || !item || item.archived || (unlink ? item.compoundId !== entry.compound.compoundId : item.compoundId !== null)) {
      throw new Error('请选择符合条件的库存瓶。');
    }
    const compound = entry.compound;
    if (!window.confirm((unlink ? '解除库存瓶的关联' : '确认将所选库存瓶关联为「' + compound.preferredName + '」') + '？')) return;
    const stored = at.compounds.find((value) => value.compoundId === compound.compoundId);
    const name = item.originalImportName ?? (unlink ? stored?.preferredName ?? compound.preferredName : null);
    const next: InventoryItem = {
      ...item,
      compoundId: unlink ? null : compound.compoundId,
      originalImportName: name,
      dataSources: [
        ...item.dataSources,
        {
          sourceId: crypto.randomUUID(),
          kind: 'user-input',
          reference: unlink ? '手工解除身份关联' : '手工确认化合物身份',
          fields: ['compoundId', 'originalImportName'],
        },
      ],
    };
    const revision = await repo.writeInventory({
      expectedInventoryRevision: at.inventoryRevision,
      ...(!unlink && !stored ? { addCompounds: [compound] } : {}),
      updateItems: [next],
    });
    await changed(revision, unlink ? '已解除库存关联。' : '已关联库存瓶。', compound.compoundId);
  }

  const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement | HTMLTextAreaElement;
  function edit(value?: Compound): void {
    guard();
    editing = value;
    form.reset();
    const values = {
      nameZh: value?.nameZh ?? '',
      nameEn: value?.nameEn ?? '',
      abbreviation: value?.abbreviation ?? '',
      aliases: value?.aliases.join('\n') ?? '',
      categories: value?.catalogCategories?.join('\n') ?? '',
      cas: value?.cas ?? '',
      formula: value?.molecularFormula ?? '',
      mw: value?.averageMolarMass?.value?.toString() ?? '',
      salt: value?.chemicalForm.saltForm ?? '',
      hydrate: value?.chemicalForm.hydrationState ?? '',
      reference: value?.dataSources.find((source) => source.kind === 'user-input')?.reference ?? '',
    };
    for (const [name, text] of Object.entries(values)) field(name).value = text;
    form.hidden = false;
    form.scrollIntoView({ block: 'nearest' });
    field('nameZh').focus();
  }

  form.onsubmit = (event) => {
    event.preventDefault();
    void run(async () => {
      const at = guard(), value = (name: string) => field(name).value;
      const next = createCustomCompound(
        {
          nameZh: value('nameZh'),
          nameEn: value('nameEn'),
          abbreviation: value('abbreviation'),
          aliases: value('aliases').split('\n'),
          categories: value('categories').split('\n'),
          cas: value('cas'),
          formula: value('formula'),
          mw: value('mw'),
          salt: value('salt'),
          hydrate: value('hydrate'),
          reference: value('reference'),
        },
        editing,
      );
      if (
        editing &&
        at.items.some((item) => item.compoundId === editing?.compoundId) &&
        (next.cas !== editing.cas ||
          next.molecularFormula !== editing.molecularFormula ||
          JSON.stringify(next.chemicalForm) !== JSON.stringify(editing.chemicalForm) ||
          next.averageMolarMass?.value !== editing.averageMolarMass?.value)
      ) {
        throw new Error('该身份仍被库存引用，请先解除关联后再修改物性和身份。');
      }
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
  action('edit', () => {
    const value = current()?.compound;
    if (value && isCustomCompound(value)) edit(value);
  });
  action('remove', async () => {
    const at = guard(), value = current()?.compound;
    if (!value || !isCustomCompound(value) || !window.confirm('删除当前自定义化合物？')) return;
    const revision = await repo.deleteCompound(value.compoundId, at.inventoryRevision);
    await changed(revision, '已删除自定义化合物。');
  });
  action('export', () => {
    const uri = URL.createObjectURL(new Blob([customLibraryJson(custom())], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.href = uri;
    anchor.download = 'LabStoich-CustomCompounds.json';
    anchor.click();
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
      const known = new Set(at.compounds.map((value) => value.compoundId));
      const ids = records.filter((value) => known.has(value.compoundId)).map((value) => value.preferredName + ' 的 ID 已存在');
      const errors = [...ids, ...compoundConflicts([...builtins, ...at.compounds], records)];
      if (errors.length) throw new Error('未导入。发现 ' + errors.length + ' 项冲突：' + errors.slice(0, 8).join('；'));
      pending = records;
      button('commit-import').disabled = false;
      setStatus('待导入 ' + records.length + ' 条：' + records.slice(0, 6).map((value) => value.preferredName).join('、') + '。确认后一次提交。');
    });
  };
  action('commit-import', async () => {
    const at = guard();
    if (!pending) return;
    const revision = await repo.writeInventory({ expectedInventoryRevision: at.inventoryRevision, addCompounds: pending });
    await changed(revision, '自定义库已导入。');
  });
  action('cancel-form', () => { form.hidden = true; });

  const closeDialog = () => { if (!busy) dialog.close(); };
  button('close').onclick = closeDialog;
  button('close-foot').onclick = closeDialog;
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });

  for (const chip of dialog.querySelectorAll<HTMLButtonElement>('[data-catalog-source]')) {
    chip.onclick = () => {
      const next = chip.dataset['catalogSource'] as SourceFilter | undefined;
      if (!next) return;
      sourceFilter = next;
      for (const btn of dialog.querySelectorAll<HTMLButtonElement>('[data-catalog-source]')) {
        btn.setAttribute('aria-pressed', String(btn.dataset['catalogSource'] === sourceFilter));
      }
      renderResults();
    };
  }

  resultsList.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const card = target.closest<HTMLButtonElement>('[data-compound-id]');
    const id = card?.dataset['compoundId'];
    if (!id || id === selectedId) return;
    selectedId = id;
    updateCardSelection();
    renderDetail();
  });

  input('query').oninput = input('tolerance').oninput = categories.onchange = regulations.onchange = () => renderResults();
  input('bottle-query').oninput = renderDetail;
  bottles.onchange = renderBottleActions;

  return () => {
    form.hidden = true;
    pending = undefined;
    sourceFilter = 'all';
    for (const btn of dialog.querySelectorAll<HTMLButtonElement>('[data-catalog-source]')) {
      btn.setAttribute('aria-pressed', String(btn.dataset['catalogSource'] === 'all'));
    }
    button('commit-import').disabled = true;
    const rowId = selectedRowId();
    const row = rowId ? findRow(rowId) : undefined;
    lastDensityEntryId = '';
    input('query').value = row?.name ?? '';
    query('#catalog-target').textContent = row && isEmptyReagentRow(row)
      ? '目标：填入当前空行'
      : '目标：新增一行加入（不覆盖当前行）';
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
