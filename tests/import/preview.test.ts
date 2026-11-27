import { describe, expect, it, vi } from 'vitest';
import { utils, write } from 'xlsx';
import type { Compound } from '../../src/chemistry/types';
import { validateInventoryDensityBinding } from '../../src/inventory/density-binding';
import type { InventoryItem } from '../../src/inventory/types';
import { parseFileCore } from '../../src/import/parse-core';
import { checkFieldMapping, filterImportRows, previewImport, recommendFieldMapping } from '../../src/import/preview';
import type { FieldMapping, ImportDecision, ImportField, ImportPreview, ImportPreviewRow, InventorySnapshot, SheetSelection } from '../../src/import/preview';
import type { ParsedWorkbook } from '../../src/import/types';

async function parse(input: string | Uint8Array<ArrayBuffer>, fileName = '合成.csv') {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const result = await parseFileCore(new File([bytes], fileName));
  if (result.status !== 'success') throw new Error(JSON.stringify(result.issues));
  return result.workbook;
}
const emptySnapshot: InventorySnapshot = { inventoryRevision: 0, compounds: [], items: [] };
const prepare = (workbook: ParsedWorkbook, sheetIndex = 0, headerRow = 1, extra: Partial<SheetSelection> = {}) => {
  const sheet = workbook.sheets[sheetIndex]!;
  const selection: SheetSelection = {
    sessionId: workbook.sessionId, sheetId: sheet.sheetId, headerRow, firstDataRow: headerRow + 1,
    lastDataRow: null, laboratoryId: null, confirmedLocation: null, ...extra,
  };
  const mapping: FieldMapping = {
    sheetId: sheet.sheetId, purityKind: 'unknown', purityScale: null, densityUnit: null,
    columns: recommendFieldMapping(sheet, [headerRow, ...selection.additionalHeaderRows ?? []]).columns,
  };
  return { sheet, selection, mapping };
};
async function preview(csv: string, options: Partial<FieldMapping> = {}, selectionOptions: Partial<SheetSelection> = {}) {
  const workbook = await parse(csv);
  const { selection, mapping } = prepare(workbook, 0, 1, selectionOptions);
  const configured = { ...mapping, ...options };
  const value = await previewImport(workbook, [selection], [configured], emptySnapshot);
  return { workbook, selection, mapping: configured, value, first: value.rows[0]! };
}

const choose = (row: ImportPreviewRow, compound: Extract<ImportDecision, { action: 'create-item' }>['compound'] = { action: 'leave-unlinked' },
  independentBottleReason?: string): ImportDecision => ({
  rowKey: row.rowKey, action: 'create-item', compound,
  acknowledgedIssueCodes: row.issues.map(issue => issue.code),
  ...(independentBottleReason === undefined ? {} : { independentBottleReason }),
});
const apply = (source: Pick<Awaited<ReturnType<typeof preview>>, 'workbook' | 'selection' | 'mapping'>,
  value: ImportPreview, decisions: readonly ImportDecision[], snapshot = emptySnapshot) =>
  previewImport(source.workbook, [source.selection], [source.mapping], snapshot, { expectedPreviewId: value.previewId!, decisions });
const evidence = (row: ImportPreviewRow, field: ImportField) => row.fields.find(entry => entry.target === field);

const compound: Compound = {
  compoundId: 'known', preferredName: '合成 A', nameEn: 'Synthetic A', aliases: ['Alias A'],
  cas: '64-17-5', averageMolarMass: { kind: 'average', unit: 'g/mol', value: 46.07 },
  chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'unverified',
  dataSources: [{ sourceId: 'fixture', kind: 'user-input', reference: '合成证据',
    fields: ['preferredName', 'nameEn', 'aliases', 'cas', 'averageMolarMass'] }],
};

describe('逐 Sheet 表头与映射', () => {
  it('推荐中英文表头，存储温度不推荐为位置，选择数据前的多层表头', async () => {
    const workbook = await parse('标题\n试剂名称,Storage temperature,品牌\nEnglish Name,保存温度,Manufacturer\n甲,冷藏,合成厂');
    const { sheet, selection } = prepare(workbook, 0, 2, { additionalHeaderRows: [3], firstDataRow: 4 });
    const recommended = recommendFieldMapping(sheet, [2, 3]);
    expect(recommended.suggestions.map(x => [x.target, x.columnIndex, x.rowNumber]))
      .toEqual([['name', 1, 2], ['brand', 3, 2], ['nameEn', 1, 3]]);
    expect(recommended.columns).toEqual([{ target: 'brand', columnIndex: 3 }]);
    expect(selection.firstDataRow).toBe(4);
  });

  it('支持人工改、清空、重用建议，定位两个方向的冲突', async () => {
    const base = await preview('名称,位置,备注\n合成甲,A1,仅供测试');
    const { workbook, selection, mapping } = base;
    expect(checkFieldMapping({ ...mapping, columns: [
      { target: 'name', columnIndex: 1 }, { target: 'room', columnIndex: 1 }, { target: 'name', columnIndex: 2 },
    ] }).map(issue => issue.code)).toEqual(['source-column-conflict', 'target-field-conflict']);
    const manual = await previewImport(workbook, [selection], [{ ...mapping, columns: [
      { target: 'name', columnIndex: 1 }, { target: 'room', columnIndex: 2 },
    ] }]);
    expect(manual.rows[0]!.itemCandidate?.location).toEqual({ rawText: null, room: 'A1', storage: null });
    expect(evidence(manual.rows[0]!, 'notes')).toBeUndefined();
    const cleared = await previewImport(workbook, [selection], [{ ...mapping, columns: [] }]);
    expect(cleared.issues.map(issue => issue.code)).toContain('missing-name-mapping');
    const restored = await previewImport(workbook, [selection], [mapping], emptySnapshot);
    expect(restored).toEqual(base.value);
  });

  it('真实多 Sheet XLSX 各自确认表头、使用不同列序且保留稀疏原行', async () => {
    const book = utils.book_new();
    const first = utils.aoa_to_sheet([['合成标题'], ['名称', '瓶号'], [], ['虚构甲', '000001']]);
    first['!merges'] = [utils.decode_range('A1:B1')];
    utils.book_append_sheet(book, first, '合成冷藏区');
    utils.book_append_sheet(book, utils.aoa_to_sheet([['Location', 'Name'], ['A-4', 'Synthetic B']]), '合成常温区');
    const workbook = await parse(new Uint8Array(write(book, { type: 'array', bookType: 'xlsx' })), '合成.xlsx');
    const tab1 = prepare(workbook, 0, 2), tab2 = prepare(workbook, 1);
    const selections = [tab1.selection, tab2.selection], mappings = [tab1.mapping, tab2.mapping];
    const result = await previewImport(workbook, selections, mappings);
    expect(result.rows.map(row => [row.source.sheetName, row.source.rowNumber, row.itemCandidate?.originalImportName]))
      .toEqual([['合成冷藏区', 4, '虚构甲'], ['合成常温区', 2, 'Synthetic B']]);
    expect(result.rows[0]!.itemCandidate?.location).toBeNull();
    expect(result.rows[0]!.locations[0]).toMatchObject({ origin: 'sheet-suggestion', location: { rawText: '合成冷藏区' } });
    expect(result.rows[1]!.itemCandidate?.location?.rawText).toBe('A-4');
    expect(result.rows[0]!.itemCandidate?.bottleNumber).toBe('000001');
    const wrongHeader = await previewImport(workbook, [{ ...tab1.selection, headerRow: 4 }], [tab1.mapping]);
    expect(wrongHeader.issues[0]?.code).toBe('inventory-snapshot-unavailable');
    expect(wrongHeader.issues.some(x => x.code === 'invalid-selection')).toBe(true);
    const changed = await previewImport(workbook, [{ ...tab1.selection, headerRow: 1 }, tab2.selection], mappings);
    expect(changed.previewId).not.toBe(result.previewId);
  });

  it('优先保留行位置与柜号，注明整表冲突、备注证据及整表回退', async () => {
    const location = { rawText: '范围 B', room: null, storage: null };
    const { value } = await preview('名称,存放位置,柜号,备注\n虚构甲,范围 A,A3,可能在别处\n虚构乙,,,说明',
      {}, { confirmedLocation: location });
    expect(value.rows[0]!.itemCandidate?.location).toEqual({ rawText: '范围 A', room: null, storage: 'A3' });
    expect(value.rows[0]!.locations.map(x => x.origin)).toEqual(['row', 'confirmed-sheet', 'notes']);
    expect(value.rows[0]!.issues).toContainEqual(expect.objectContaining({ code: 'location-conflict', columnIndex: 2 }));
    expect(value.rows[1]!.itemCandidate?.location).toEqual(location);
  });
});

describe('来源、化学字段与库存候选', () => {
  it.each([['64-17-5', 'valid', undefined], ['64 17 5', 'invalid', 'invalid-cas-format'],
    ['64-17-6', 'invalid', 'invalid-cas-checksum'], ['６４－１７－５', 'valid', undefined]])(
    '区分 CAS 原文 %s 的格式和校验位', async (cas, state, code) => {
      const { first } = await preview('名称,CAS\n合成甲,' + cas);
      expect(evidence(first, 'cas')).toMatchObject({ raw: cas, state, columnIndex: 2 });
      expect(first.issues.find(issue => issue.code === code)?.fieldPath).toBe(code ? 'cas' : undefined);
      expect(first.compoundCandidate?.verificationStatus).toBe('unverified');
      expect(first.itemCandidate?.compoundId).toBeNull();
    });

  it('科学计数、全角、规格单位及原行列保留，坏 MW 无默认', async () => {
    const { value } = await preview('名称,MW,规格,货号\n合成甲,４．６０７e1 g/mol,100 g,000012\n合成乙,1e999,25g,12345678901234567890');
    const [first, second] = value.rows;
    expect(first!.compoundCandidate?.averageMolarMass).toEqual({ kind: 'average', value: 46.07, unit: 'g/mol' });
    expect(evidence(first!, 'specification')).toMatchObject({ raw: '100 g', value: 100, unit: 'g', state: 'valid' });
    expect(evidence(second!, 'specification')).toMatchObject({ raw: '25g', value: 25, unit: 'g' });
    expect(evidence(second!, 'catalogNumber')?.value).toBe('12345678901234567890');
    expect(evidence(first!, 'catalogNumber')?.value).toBe('000012');
    expect(second!.compoundCandidate?.averageMolarMass).toBeNull();
    expect(second!.issues[0]).toMatchObject({ code: 'invalid-molar-mass', source: { fileName: '合成.csv', sheetId: 'sheet-1', rowNumber: 3 }, columnIndex: 2 });
  });

  it('缺少名称禁止生成库存，选填未知保留空值', async () => {
    const { value } = await preview('名称,MW,CAS,纯度,密度,位置\n,12,,,未注明,A1\n合成甲,未注明,,,,');
    expect(value.rows[0]).toMatchObject({ status: 'blocked', itemCandidate: null, canImport: false });
    expect(filterImportRows(value, { statuses: ['blocked'] }).map(row => row.source.rowNumber)).toEqual([2]);
    expect(evidence(value.rows[0]!, 'name')).toMatchObject({ raw: '', state: 'missing' });
    expect(value.rows[0]!.issues).toContainEqual(expect.objectContaining({ code: 'missing-name', columnIndex: 1 }));
    expect(value.rows[1]!.compoundCandidate).toMatchObject({ cas: null, averageMolarMass: null });
    expect(value.rows[1]!.itemCandidate).toMatchObject({ location: null, purity: null });
    expect(value.rows[1]!.bottleDensityCandidate).toBeNull();
  });

  it('纯度语义独立，保留 HPLC、assay、未知、分数和显式零', async () => {
    const content = '名称,纯度\n合成甲,98.5％\n合成乙,0\n合成丙,未注明';
    const { value } = await preview(content, { purityKind: 'hplc-area-percent', purityScale: 'percent' });
    expect(value.rows.map(row => row.itemCandidate?.purity)).toEqual([
      { kind: 'hplc-area-percent', value: 98.5, unit: 'percent', method: null },
      { kind: 'hplc-area-percent', value: 0, unit: 'percent', method: null }, null,
    ]);
    const unknown = await preview('名称,纯度\n合成甲,98.5');
    expect(unknown.first.itemCandidate?.purity).toEqual({ kind: 'other', description: '98.5' });
    const fraction = await preview('名称,纯度\n合成甲,0.985\n合成乙,98.5%', { purityKind: 'assay-percent', purityScale: 'fraction' });
    expect(fraction.first.itemCandidate?.purity).toMatchObject({ kind: 'assay-percent', value: 98.5 });
    expect(fraction.value.rows[1]!.issues[0]?.code).toBe('purity-scale-conflict');
  });

  it('HPLC 表头或检测方法与质量纯度配置冲突时只保留声明', async () => {
    for (const csv of ['名称,HPLC纯度\n合成甲,98.5%', '名称,纯度,检测方法\n合成甲,98.5%,HPLC']) {
      const { first } = await preview(csv, { purityKind: 'mass-percent', purityScale: 'percent' });
      expect(first.itemCandidate?.purity).toEqual({ kind: 'other', description: '98.5%' });
      expect(first.issues.map(issue => issue.code)).toContain('purity-type-conflict');
    }
  });

  it('密度在单位、组成、来源、关联确认齐全后成为瓶候选，温度无默认', async () => {
    const base = await preview('名称,密度,密度单位,组成条件,密度来源,密度核验状态\n合成甲,1.20 g/mL,g/mL,合成混合液 A,合成标签,已核验\n合成乙,1.20,kg/m³,,,\n合成丙,1.20 g/mL,,,,' );
    expect(base.first.bottleDensityCandidate).toBeNull();
    expect(evidence(base.first, 'densityValue')).toMatchObject({ raw: '1.20 g/mL', value: 1.2, unit: 'g/mL' });
    expect(base.value.rows[1]!.issues.some(issue => issue.code === 'density-unit-conflict')).toBe(true);
    expect(base.value.rows[2]!.issues.some(issue => issue.code === 'density-conditions-missing')).toBe(true);
    const candidate = base.first.compoundCandidate!;
    const confirmed = await apply(base, base.value, [choose(base.first, { action: 'create-compound', identity: {
      preferredName: candidate.preferredName, aliases: [], chemicalForm: candidate.chemicalForm,
    } })]);
    const row = confirmed.rows[0]!;
    expect(row.bottleDensityCandidate).toMatchObject({
      value: 1.2, compositionCondition: '合成混合液 A', referenceTemperatureC: null, verificationStatus: 'unverified',
    });
    expect(row.itemCandidate?.compoundId).toBe(row.compoundCandidate?.compoundId);
    expect(validateInventoryDensityBinding(row.densityBindingCandidate, {
      compounds: [row.compoundCandidate!], items: [row.itemCandidate!], references: [],
    }).status).toBe('success');
  });

  it('拒用公式、公式缓存以及 Excel 数字型瓶号，原始显示与词法保留', async () => {
    const book = utils.book_new();
    const sheet = utils.aoa_to_sheet([['名称', '瓶号', 'MW', '备注'], ['合成甲', 12, 18, '=1+1']]);
    sheet.B2!.z = '00000';
    sheet.C2!.f = '9+9';
    utils.book_append_sheet(book, sheet, '合成表');
    const workbook = await parse(new Uint8Array(write(book, { type: 'array', bookType: 'xlsx' })), '合成.xlsx');
    const { selection, mapping } = prepare(workbook);
    const before = structuredClone(workbook);
    const result = await previewImport(workbook, [selection], [mapping]);
    expect(evidence(result.rows[0]!, 'bottleNumber')).toMatchObject({ raw: 12, cell: { displayText: '00012' }, state: 'invalid' });
    expect(evidence(result.rows[0]!, 'averageMolarMass')).toMatchObject({ state: 'invalid', cell: { formula: { cachedValue: 18 } } });
    expect(result.rows[0]!.itemCandidate?.notes).toBeNull();
    expect(workbook).toEqual(before);
  });

  it('CSV 引号内换行按物理行追踪，原文本以数据保留', async () => {
    const { value } = await preview('名称,备注\n合成甲,"<img src=x>\n中文"\n合成乙,备注');
    expect(value.rows.map(row => row.source.rowNumber)).toEqual([2, 4]);
    expect(evidence(value.rows[0]!, 'notes')?.raw).toBe('<img src=x>\n中文');
  });
});

describe('候选、人工决策、统计和安全', () => {
  it('同 CAS 不同瓶和不同实验室分别保留，发现批内与显式快照重复', async () => {
    const base = await preview('名称,CAS,瓶号,批号\n合成 A,64-17-5,0001,L1\n合成 A,64-17-5,0002,L1\n合成 A,64-17-5,0001,L1',
      {}, { laboratoryId: 'lab-1' });
    const item: InventoryItem = {
      inventoryItemId: 'known-bottle', compoundId: 'known', laboratoryId: 'lab-1', bottleNumber: '0001',
      verificationStatus: 'unverified', dataSources: [{ sourceId: 'bottle', kind: 'user-input', reference: '合成来源',
        fields: ['inventoryItemId', 'compoundId', 'laboratoryId', 'bottleNumber'] }],
    };
    const snapshot = { inventoryRevision: 1, compounds: [compound], items: [item, { ...item, laboratoryId: 'lab-2', inventoryItemId: 'other-lab' }] };
    const result = await previewImport(base.workbook, [base.selection], [base.mapping], snapshot);
    expect(result.rows[0]!.duplicateMatches.map(match => match.kind)).toEqual(['existing', 'batch']);
    expect(result.rows[1]!.duplicateMatches).toEqual([]);
    expect(result.stats.duplicateRows).toBe(2);
    expect(result.rows[1]!.itemCandidate?.inventoryItemId).not.toBe(result.rows[0]!.itemCandidate?.inventoryItemId);
    expect(result.rows[1]!.compoundMatches[0]?.reasons).toEqual(['cas', 'name']);
    const limited = await previewImport(base.workbook, [{ ...base.selection, laboratoryId: null }], [base.mapping], snapshot);
    expect(limited.rows[0]!.duplicateMatches.map(match => match.kind)).toEqual(['batch']);
  });

  it('库区未确认的归档瓶仍触发导入重复提示', async () => {
    const base = await preview('名称,瓶号\n合成瓶,001', {}, { laboratoryId: 'test-zone' });
    const item: InventoryItem = {
      inventoryItemId: 'archived-bottle', compoundId: null, laboratoryId: null, bottleNumber: '００１',
      archived: true, verificationStatus: 'unverified', dataSources: [{
        sourceId: 'archived-source', kind: 'user-input', reference: '合成来源', fields: ['inventoryItemId', 'bottleNumber'],
      }],
    };
    const result = await previewImport(base.workbook, [base.selection], [base.mapping],
      { ...emptySnapshot, items: [item] });
    expect(result.rows[0]!.duplicateMatches).toEqual([{ kind: 'existing', inventoryItemId: item.inventoryItemId, reason: 'bottle-label' }]);
  });

  it('相同名称但盐型、水合态冲突，近似 MW 只是候选', async () => {
    const base = await preview('名称,盐型,水合状态,MW\n合成 A,盐型 B,一水,46.07 g/mol\n另一个,未注明,,46.08 g/mol');
    const snapshot = { ...emptySnapshot, compounds: [compound] };
    const result = await previewImport(base.workbook, [base.selection], [base.mapping], snapshot);
    expect(result.rows[0]!.compoundMatches[0]?.conflicts).toEqual(['salt-form', 'hydration']);
    expect(result.rows[1]!.compoundMatches[0]?.reasons).toEqual(['near-mw']);
    const linked = await apply(base, result, result.rows.map(row => choose(row, { action: 'link-existing', compoundId: 'known' })), snapshot);
    expect(linked.rows.every(row => !row.canImport && row.itemCandidate?.compoundId === null)).toBe(true);
    const unlinked = await apply(base, result, [choose(result.rows[0]!)], snapshot);
    expect(unlinked.rows[0]).toMatchObject({ canImport: true, itemCandidate: { compoundId: null } });
  });

  it('允许人工链接兼容身份，状态与是否确认独立', async () => {
    const base = await preview('名称,CAS,位置,品牌,批号\nAlias A,64-17-5,A1,虚构,L01\nAlias A,64-17-5,A1,虚构,L01\n另一个,,,虚构,L02');
    const snapshot = { ...emptySnapshot, compounds: [compound] };
    const initial = await previewImport(base.workbook, [base.selection], [base.mapping], snapshot);
    expect(initial.stats).toMatchObject({ sourceRows: 3, previewRows: 3, confirmedRows: 0, duplicateRows: 2, reviewRows: 2 });
    const [first, second, third] = initial.rows;
    const action = { action: 'link-existing', compoundId: 'known' } as const;
    const incomplete = await apply(base, initial, [choose(first!, action)], snapshot);
    expect(incomplete.rows[0]!.canImport).toBe(false);
    expect(incomplete.rows[0]!.issues.at(-1)?.code).toBe('decision-incomplete');
    const decided = await apply(base, initial, [choose(first!, action, '人工确认独立容器'),
      { rowKey: second!.rowKey, action: 'skip' }, choose(third!)], snapshot);
    expect(decided.rows[0]).toMatchObject({ status: 'review', canImport: true, itemCandidate: { compoundId: 'known' } });
    expect(decided.stats).toMatchObject({ confirmedRows: 2, suggestedNewItems: 2, suggestedSkippedRows: 1, reviewRows: 0 });
    expect(filterImportRows(decided, { sheetId: 'sheet-1', statuses: ['review'], possibleDuplicate: true }).map(row => row.rowKey))
      .toEqual([first!.rowKey, second!.rowKey]);
  });

  it('源数据、选择、映射、快照版本或会话改变会使旧决策失效', async () => {
    const base = await preview('名称,品牌\n合成甲,示例');
    const decisionSet = { expectedPreviewId: base.value.previewId!, decisions: [choose(base.first)] };
    const changedSource = structuredClone(base.workbook);
    Object.assign(changedSource.sheets[0]!.rows[1]!.cells[0]!, { raw: '合成乙' });
    for (const args of [
      [changedSource, [base.selection], [base.mapping], emptySnapshot],
      [base.workbook, [{ ...base.selection, lastDataRow: 2 }], [base.mapping], emptySnapshot],
      [base.workbook, [base.selection], [{ ...base.mapping, purityScale: 'fraction' as const }], emptySnapshot],
      [base.workbook, [base.selection], [base.mapping], { ...emptySnapshot, inventoryRevision: 1 }],
      [base.workbook, [base.selection], [base.mapping], { ...emptySnapshot, compounds: [compound] }],
    ] as const) {
      const [workbook, selections, mappings, snapshot] = args;
      const result = await previewImport(workbook, selections, mappings, snapshot, decisionSet);
      expect(result.issues.some(issue => issue.code === 'stale-preview')).toBe(true);
      expect(result.stats.confirmedRows).toBe(0);
    }
  });

  it('拒绝危险属性、异常结构与深层输入，不读取浏览器存储', async () => {
    const base = await preview('名称\n合成甲');
    vi.stubGlobal('localStorage', { getItem: () => { throw new Error('unexpected storage access'); } });
    vi.stubGlobal('indexedDB', { open: () => { throw new Error('unexpected database access'); } });
    try {
      expect((await previewImport(base.workbook, [base.selection], [base.mapping])).rows).toHaveLength(1);
      const dangerous = JSON.parse('{"__proto__":{"polluted":1}}');
      expect((await previewImport(dangerous, [base.selection], [base.mapping])).issues[0]?.code).toBe('invalid-workbook');
      const malformed = { ...base.workbook, sheets: [{ ...base.workbook.sheets[0]!, headerCandidates: [999] }] };
      expect((await previewImport(malformed, [base.selection], [base.mapping])).previewId).toBeNull();
      let deeplyNested: unknown = null;
      for (let depth = 0; depth < 30; depth++) deeplyNested = [deeplyNested];
      const large = { ...base.mapping, ignored: deeplyNested };
      expect((await previewImport(base.workbook, [base.selection], [large])).previewId).toBeNull();
    } finally { vi.unstubAllGlobals(); }
  });

  it('在大批重复桶中限制候选数量，同时保留全量行与精确统计', async () => {
    const count = 3000;
    const { value } = await preview('名称,瓶号\n' + Array.from({ length: count }, () => '合成甲,0001').join('\n'));
    expect(value.stats).toMatchObject({ previewRows: count, duplicateRows: count, reviewRows: count });
    expect(value.rows.every(row => row.duplicateMatches.length === 20)).toBe(true);
    expect(value.rows.at(-1)!.issues.some(issue => issue.code === 'candidate-limit')).toBe(true);
  }, 15_000);
});
