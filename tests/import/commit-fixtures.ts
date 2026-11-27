import type { ImportCommitConfirmation } from '../../src/import/commit-types';
import { previewImport, recommendFieldMapping } from '../../src/import/preview';
import type { FieldMapping, ImportDecision, InventorySnapshot, SheetSelection } from '../../src/import/preview-types';
import type { ParsedWorkbook } from '../../src/import/types';

export const syntheticSheets = [
  { name: '合成主库', rows: [
    ['合成标题'],
    ['名称', 'CAS', '位置', '瓶号', 'MW', 'HPLC纯度', '密度', '组成条件', '密度来源', '密度参考温度'],
    ['合成化合物', '64-17-5', '合成位置 A', '0001', 46.07, '98.5%', '0.80 g/mL', '合成混合液', '合成标签 A', 20],
    ['合成化合物', '64-17-5', '合成位置 B', '0002', 46.07, '97%', '0.79 g/mL', '另一合成组成', '合成标签 B', 25],
    ['合成跳过', '', '', '', 123],
    ['', '', '', '', 50],
  ] },
  { name: '合成次库', rows: [
    ['位置', '名称', '分子量', '批号', '密度'],
    ['合成位置 C', '合成新身份', '不能作为数值', '0004', '0.7 g/mL'],
    ['合成位置 D', '合成未知', '', '0005', ''],
  ] },
];

export async function confirmationFor(workbook: ParsedWorkbook, snapshot: InventorySnapshot, requestId: string): Promise<ImportCommitConfirmation> {
  const selections: SheetSelection[] = workbook.sheets.map(sheet => {
    const headerRow = sheet.sheetName === '合成主库' ? 2 : 1;
    return { sessionId: workbook.sessionId, sheetId: sheet.sheetId, headerRow, firstDataRow: headerRow + 1,
      lastDataRow: null, laboratoryId: 'fixture-lab', confirmedLocation: null };
  });
  const mappings: FieldMapping[] = workbook.sheets.map((sheet, index) => ({
    sheetId: sheet.sheetId, columns: recommendFieldMapping(sheet, [selections[index]!.headerRow!]).columns,
    averageMolarMassUnit: 'g/mol', purityKind: sheet.sheetName === '合成主库' ? 'hplc-area-percent' : 'unknown',
    purityScale: null, densityUnit: null,
  }));
  const preview = await previewImport(workbook, selections, mappings, snapshot);
  if (!preview.previewId) throw new Error('合成预览未建立');
  const decisions: ImportDecision[] = preview.rows.map(row => {
    const name = row.itemCandidate?.originalImportName;
    if (row.status === 'blocked' || name === '合成跳过') return { rowKey: row.rowKey, action: 'skip' };
    const candidate = row.compoundCandidate;
    const compound = name === '合成化合物' && snapshot.compounds.some(item => item.compoundId === 'known')
      ? { action: 'link-existing' as const, compoundId: 'known' }
      : name?.startsWith('合成新') && candidate
        ? { action: 'create-compound' as const, identity: {
          preferredName: candidate.preferredName, aliases: candidate.aliases, chemicalForm: candidate.chemicalForm,
          cas: candidate.cas ?? null, averageMolarMass: candidate.averageMolarMass ?? null,
        } }
        : { action: 'leave-unlinked' as const };
    return { rowKey: row.rowKey, action: 'create-item', compound, acknowledgedIssueCodes: row.issues.map(issue => issue.code),
      ...(row.duplicateMatches.length ? { independentBottleReason: '合成验收已核对为独立瓶' } : {}) };
  });
  return { workbook, selections, mappings, requestId, previewId: preview.previewId, expectedInventoryRevision: snapshot.inventoryRevision, decisions };
}
