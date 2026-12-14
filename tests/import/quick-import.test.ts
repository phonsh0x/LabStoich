import { describe, expect, test } from 'vitest';
import type { CatalogEntry } from '../../src/catalog/types';
import type { Compound } from '../../src/chemistry/types';
import { previewImport } from '../../src/import/preview';
import type { ParsedSheet, ParsedWorkbook } from '../../src/import/types';
import type { InventoryItem } from '../../src/inventory/types';
import type { InventoryArchive } from '../../src/storage/inventory-types';
import {
  analyzeQuickPreview,
  buildAiBackfillPrompt,
  buildBackfillWritePlan,
  buildQuickMapping,
  inspectBatchMissing,
  matchBatchWithCatalog,
  reviewBatchWithCatalog,
  parseAiBackfillInput,
  pickBestHeaderRow,
  type BatchItemHealth,
} from '../../src/ui/import/quick-import';

function makeSheet(rowsData: readonly (readonly (string | number | null)[])[]): ParsedSheet {
  const rows = rowsData.map((values, rowIdx) => ({
    rowNumber: rowIdx + 1,
    cells: values.map((val, colIdx) => ({
      columnIndex: colIdx + 1,
      kind: val === null || val === '' ? ('blank' as const) : typeof val === 'number' ? ('number' as const) : ('text' as const),
      raw: val === '' ? null : val,
      sourceType: null,
      sourceValueText: val === null ? null : String(val),
      displayText: val === null ? '' : String(val),
      numberFormat: null,
      formula: null,
    })),
  }));
  return {
    sheetId: 'sheet-1',
    sheetName: '试剂库',
    visibility: 'visible',
    rowCount: rows.length,
    headerCandidates: rows
      .filter((row) => row.cells.some((c) => c.kind === 'text' && String(c.raw).trim()))
      .map((r) => r.rowNumber)
      .slice(0, 5),
    rows,
  };
}

function makeCatalogEntry(
  id: string,
  nameZh: string,
  nameEn: string,
  cas: string | null,
  mw: number,
  density?: { value: number; temperatureC: number; condition: string },
): CatalogEntry {
  return {
    compound: {
      compoundId: id,
      preferredName: nameZh,
      nameZh,
      nameEn,
      aliases: [],
      abbreviation: null,
      cas,
      molecularFormula: 'C2H6O',
      averageMolarMass: { kind: 'average', unit: 'g/mol', value: mw },
      chemicalForm: { saltForm: null, hydrationState: null },
      verificationStatus: 'unverified',
      dataSources: [
        {
          sourceId: `${id}:src`,
          kind: 'external-reference',
          reference: 'PubChem · CID 702',
          fields: ['preferredName', 'nameZh', 'nameEn', 'averageMolarMass', ...(cas ? (['cas'] as const) : []), 'molecularFormula'],
        },
      ],
    },
    categories: ['溶剂'],
    regulations: [],
    record: {
      id,
      nameZh,
      nameEn,
      aliases: [],
      abbreviation: null,
      cas,
      formula: 'C2H6O',
      mw,
      smiles: null,
      inchiKey: null,
      pubChemCid: 702,
      categories: ['溶剂'],
      uses: [],
      physicalState: density ? 'liquid' : 'solid',
      density: density ? { ...density, unit: 'g/mL' } : null,
      form: { kind: 'pure', salt: null, hydrate: null, solvate: null, stereochemistry: null, concentration: null },
      sources: [
        {
          fields: ['nameZh', 'cas', 'mw', ...(density ? ['density'] : [])],
          provider: 'PubChem',
          record: 'CID 702',
          url: 'https://pubchem.ncbi.nlm.nih.gov/compound/702',
          licence: 'Public Domain',
          verifiedOn: '2026-12-01',
        },
      ],
    },
  };
}

describe('极速导入与导后缺失补全纯逻辑', () => {
  test('自动挑选最佳表头、静默跳过纯空行与全空映射行、跳过缺品名行并统计准确', async () => {
    const sheet = makeSheet([
      ['实验室试剂库存总表'],
      ['序号', '名称', 'CAS', 'MW', '位置'],
      [1, '乙醇', '64-17-5', 46.07, 'A柜'],
      [null, null, null, null, null], // 源表纯空行
      [2, null, null, null, null], // 仅未映射序号列有值，全部映射字段为空
      [3, '丙酮', '', '', 'B柜'],
      [4, '', '', '', 'C柜'], // 缺品名但有位置 -> 无法导入行
    ]);

    const headerRow = pickBestHeaderRow(sheet);
    expect(headerRow).toBe(2);
    const mapping = buildQuickMapping(sheet, headerRow);
    expect(mapping.averageMolarMassUnit).toBe('g/mol');

    const workbook: ParsedWorkbook = {
      sessionId: 'sess-quick-1',
      fileName: 'quick.xlsx',
      fileDigest: 'a'.repeat(64),
      byteLength: 1024,
      format: 'xlsx',
      csvOptions: null,
      sheets: [sheet],
    };

    const preview = await previewImport(
      workbook,
      [{ sessionId: 'sess-quick-1', sheetId: 'sheet-1', headerRow, firstDataRow: headerRow + 1, lastDataRow: null, laboratoryId: null, confirmedLocation: null }],
      [mapping],
      { inventoryRevision: 0, compounds: [], items: [] },
    );

    const plan = analyzeQuickPreview(preview, true);
    expect(plan.importableCount).toBe(2);
    expect(plan.skippedBlankCount).toBe(2);
    expect(plan.skippedInvalidCount).toBe(1);
    expect(plan.decisions.filter((d) => d.action === 'create-item')).toHaveLength(2);
    expect(plan.decisions.filter((d) => d.action === 'skip')).toHaveLength(2);
  });

  test('内置化合物库匹配：精确 CAS 优先、品名精确匹配、绝不覆盖原表已有字段', () => {
    const catalog = [
      makeCatalogEntry('cat-ethanol', '乙醇', 'Ethanol', '64-17-5', 46.07, { value: 0.789, temperatureC: 20, condition: '纯液体 20°C' }),
      makeCatalogEntry('cat-methanol', '甲醇', 'Methanol', '67-56-1', 32.04),
    ];

    const records: BatchItemHealth[] = [
      // 已有自填 MW=46.10，缺 CAS 和密度 -> 绝不覆盖 MW，只补 CAS 与密度
      { inventoryItemId: 'i1', compoundId: 'c1', name: '乙醇', cas: null, mw: 46.1, formula: null, hasDensity: false, missingMw: false, missingCas: true, missingDensity: true },
      // 仅靠 CAS 匹配（品名为别名/俗名）-> 补 MW
      { inventoryItemId: 'i2', compoundId: 'c2', name: '无水木精', cas: '67-56-1', mw: null, formula: null, hasDensity: true, missingMw: true, missingCas: false, missingDensity: false },
      // 已齐全 -> 不产生更新
      { inventoryItemId: 'i3', compoundId: 'c3', name: '乙醇', cas: '64-17-5', mw: 46.07, formula: 'C2H6O', hasDensity: true, missingMw: false, missingCas: false, missingDensity: false },
    ];

    const updates = matchBatchWithCatalog(records, catalog);
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({
      inventoryItemId: 'i1',
      patch: { cas: '64-17-5', density: { value: 0.789, temperatureC: 20 } },
    });
    expect(updates[0]!.patch.mw).toBeUndefined();
    expect(updates[1]).toMatchObject({
      inventoryItemId: 'i2',
      patch: { mw: 32.04 },
    });
    expect(updates[1]!.patch.cas).toBeUndefined();
  });

  test('AI 粘贴补全：支持 JSON/TSV、严格校验 MW/CAS/防 XSS 注入、绝不覆盖已有值', () => {
    const records: BatchItemHealth[] = [
      { inventoryItemId: 'i1', compoundId: 'c1', name: '二氯甲烷', cas: null, mw: null, formula: null, hasDensity: false, missingMw: true, missingCas: true, missingDensity: true },
      { inventoryItemId: 'i2', compoundId: 'c2', name: '乙酸乙酯', cas: '141-78-6', mw: 88.11, formula: null, hasDensity: false, missingMw: false, missingCas: false, missingDensity: true },
    ];

    const prompt = buildAiBackfillPrompt(records);
    expect(prompt).toContain('二氯甲烷');
    expect(prompt).toContain('严禁编造');

    const fencedJson = '```json\n' + JSON.stringify([
      { name: '二氯甲烷', mw: 84.93, cas: '75-09-2', density: 1.326 },
      { name: '乙酸乙酯', mw: 88.11, cas: '141-78-6', density: 0.902 }, // 身份相符时只填空字段
      { name: '<img src=x onerror=alert(1)>', mw: 50, cas: '64-17-5' }, // XSS 载荷拒绝
      { name: '=HYPERLINK("http://evil")', mw: 50 }, // 公式注入拒绝
    ]) + '\n```';

    const parsed = parseAiBackfillInput(fencedJson, records);
    expect(parsed.updates).toHaveLength(2);
    expect(parsed.updates[0]).toMatchObject({
      inventoryItemId: 'i1',
      patch: { mw: 84.93, cas: '75-09-2', density: { value: 1.326 } },
    });
    expect(parsed.updates[1]).toMatchObject({
      inventoryItemId: 'i2',
      patch: { density: { value: 0.902 } },
    });
    expect(parsed.updates[1]!.patch.mw).toBeUndefined();
    expect(parsed.updates[1]!.patch.cas).toBeUndefined();
    expect(parsed.rejectedMessages.length).toBeGreaterThanOrEqual(2);

    const conflict = parseAiBackfillInput(JSON.stringify([
      { name: '乙酸乙酯', mw: 999, cas: '64-17-5', density: 0.902 },
    ]), records);
    expect(conflict.updates).toEqual([]);
    expect(conflict.rejectedMessages.join('')).toContain('冲突');

    // 制表符格式 + 非法 MW 与错误 CAS 校验位拒绝
    const tsv = '品名\tMW\tCAS\t密度\n二氯甲烷\t-5\t75-09-9\tbad\n乙酸乙酯\t\t\t0.902 g/mL';
    const parsedTsv = parseAiBackfillInput(tsv, records);
    expect(parsedTsv.updates).toHaveLength(1);
    expect(parsedTsv.updates[0]!.inventoryItemId).toBe('i2');
    expect(parsedTsv.updates[0]!.patch.density?.value).toBe(0.902);
    expect(parsedTsv.rejectedMessages.some((m) => m.includes('MW 无效'))).toBe(true);
    expect(parsedTsv.rejectedMessages.some((m) => m.includes('CAS 号格式或校验位无效'))).toBe(true);
  });

  const ethanol: BatchItemHealth = {
    inventoryItemId: 'a', compoundId: 'ca', name: '乙醇', cas: '64-17-5', bottleNumber: 'A-1',
    formula: null, mw: null, hasDensity: false, missingMw: true, missingCas: false, missingDensity: true,
  };
  const second = { ...ethanol, inventoryItemId: 'b', compoundId: 'cb', bottleNumber: 'A-2', cas: '67-64-1' };

  test('F3 内置库拒绝名称、原导入名、CAS、分子式和摩尔质量冲突，保留同批对照瓶', () => {
    const library = [
      makeCatalogEntry('e', '乙醇', 'Ethanol', '64-17-5', 46.07),
      makeCatalogEntry('a', '丙酮', 'Acetone', '67-64-1', 58.08),
    ];
    const result = reviewBatchWithCatalog([
      ethanol, second, { ...ethanol, inventoryItemId: 'c', cas: '67-56-1' },
      { ...ethanol, inventoryItemId: 'd', importName: '丙酮' },
      { ...ethanol, inventoryItemId: 'e', formula: 'C3H6O' },
      { ...ethanol, inventoryItemId: 'f', mw: 58.08, missingMw: false },
    ], library);
    expect(result.conflicts).toHaveLength(5);
    expect(result.conflicts[0]).toMatch(/A-2.*丙酮/);
    expect(result.updates.map(update => update.inventoryItemId)).toEqual(['a']);
    expect(result.updates[0]?.patch.mw).toBe(46.07);
  });

  test('F4 同名只允许一条 CAS 或行标识唯一命中，冲突标识、重复指令均拒绝', () => {
    const records = [ethanol, second];
    const prompt = buildAiBackfillPrompt(records);
    expect(prompt).toContain('rowId=a');
    expect(prompt).toContain('rowId=b');
    const parse = (extra: Record<string, unknown>) =>
      parseAiBackfillInput(JSON.stringify([{ name: '乙醇', mw: 46.07, ...extra }]), records);
    expect(parse({}).updates).toEqual([]);
    expect(parse({ rowId: 'c' }).updates).toEqual([]);
    expect(parse({ rowId: 'b', cas: '64-17-5' }).updates).toEqual([]);
    expect(parse({ rowId: 'a' }).updates.map(row => row.inventoryItemId)).toEqual(['a']);
    expect(parse({ cas: '64-17-5' }).updates.map(row => row.inventoryItemId)).toEqual(['a']);
    expect(parseAiBackfillInput('乙醇\t46.07\t64-17-5', [ethanol, { ...second, cas: ethanol.cas }]).updates).toEqual([]);
    expect(parseAiBackfillInput('乙醇\t46.07\t64-17-5\t\ta', records).updates).toHaveLength(1);
    expect(parseAiBackfillInput('乙醇\t46.07\t64-17-5\n乙醇\t60\t64-17-5', records).updates).toEqual([]);
    expect(parseAiBackfillInput('乙醇\t46.07\t64-17-4', [ethanol]).updates).toEqual([]);
  });

  test('inspectBatchMissing 与 buildBackfillWritePlan 严格保留原有来源并生成合法写计划', () => {
    const comp: Compound = {
      compoundId: 'import:compound:1',
      preferredName: '丙酮',
      nameZh: '丙酮',
      nameEn: null,
      aliases: [],
      cas: null,
      averageMolarMass: null,
      chemicalForm: { saltForm: null, hydrationState: null },
      verificationStatus: 'unverified',
      dataSources: [{ sourceId: 'import:compound:1', kind: 'user-input', reference: 'quick.csv', fields: ['preferredName', 'nameZh'] }],
    };
    const item: InventoryItem = {
      inventoryItemId: 'import:item:1',
      compoundId: 'import:compound:1',
      laboratoryId: null,
      originalImportName: '丙酮',
      location: null,
      verificationStatus: 'unverified',
      dataSources: [{ sourceId: 'import:item:1', kind: 'user-input', reference: 'quick.csv', fields: ['inventoryItemId', 'compoundId', 'originalImportName'] }],
    };
    const archive: InventoryArchive = {
      schemaVersion: 1,
      inventoryRevision: 3,
      compounds: [comp],
      items: [item],
      densityReferences: [],
      densityBindings: [],
      batches: [],
      origins: [],
    };

    const report = inspectBatchMissing(archive, ['import:item:1']);
    expect(report.missingMwCount).toBe(1);
    expect(report.missingCasCount).toBe(1);
    expect(report.missingDensityCount).toBe(1);

    const plan = buildBackfillWritePlan(
      archive,
      [{
        inventoryItemId: 'import:item:1',
        name: '丙酮',
        matchReason: '内置库匹配',
        patch: {
          mw: 58.08,
          cas: '67-64-1',
          density: { value: 0.784, temperatureC: 20, condition: '纯液体', source: 'PubChem' },
        },
      }],
      { kind: 'external-reference', reference: '内置 1,888 化合物库离线补全' },
    );

    expect(plan).not.toBeNull();
    expect(plan!.expectedInventoryRevision).toBe(3);
    expect(plan!.updateCompounds).toHaveLength(1);
    expect(plan!.updateCompounds![0]!.dataSources).toHaveLength(2);
    expect(plan!.updateCompounds![0]!.dataSources[0]).toEqual(comp.dataSources[0]);
    expect(plan!.updateCompounds![0]!.averageMolarMass?.value).toBe(58.08);
    expect(plan!.updateCompounds![0]!.cas).toBe('67-64-1');
    expect(plan!.addDensityReferences).toHaveLength(1);
    expect(plan!.addDensityBindings).toHaveLength(1);
  });
});
