import { validateCompound } from '../chemistry/validation';
import { validateInventoryItems } from '../inventory/validation';
import { candidateCompound, linkedItem, stageRow } from './candidates';
import { importLimits } from './limits';
import { checkFieldMapping } from './mapping';
import { compoundIndex, duplicateIndex, duplicateKey, unscopedBottleKey } from './preview-index';
import { hasSafeData, nonempty, previewFingerprint, validParsedWorkbook, validSelection } from './preview-input';
import type {
  ColumnMapping, FieldMapping, ImportDecision, ImportDecisionSet, ImportIssue, ImportPreview, ImportPreviewRow, ImportPreviewStats,
  ImportRowStatus, InventorySnapshot, SheetSelection,
} from './preview-types';
import type { ImportSourceCoordinate, ParsedWorkbook } from './types';

export { checkFieldMapping, recommendFieldMapping } from './mapping';
export type * from './preview-types';

export function importPreviewRowKey(sessionId: string, sheetId: string, rowNumber: number): string {
  return JSON.stringify([sessionId, sheetId, rowNumber]);
}

function statsFor(rows: readonly ImportPreviewRow[], sourceRows: number, sourceFileRows = 0): ImportPreviewStats {
  const count = (predicate: (row: ImportPreviewRow) => boolean) => rows.filter(predicate).length;
  return {
    sourceFileRows, sourceRows, previewRows: rows.length,
    validRows: count(row => row.status === 'ready' || row.status === 'warning'),
    warningRows: count(row => row.issues.some(issue => issue.severity === 'warning')),
    errorRows: count(row => row.status === 'blocked'),
    duplicateRows: count(row => row.duplicateMatches.length > 0),
    reviewRows: count(row => row.status === 'review' && !row.canImport && row.decision?.action !== 'skip'),
    suggestedNewCompounds: count(row => row.canImport && row.decision?.action === 'create-item'
      && row.decision.compound.action === 'create-compound'),
    suggestedNewItems: count(row => row.canImport || (row.decision === null && (row.status === 'ready' || row.status === 'warning'))),
    suggestedSkippedRows: count(row => row.decision?.action === 'skip' || row.status === 'blocked'),
    confirmedRows: count(row => row.canImport),
  };
}

function issueAt(source: ImportSourceCoordinate, code: string, message: string, columnIndex: number | null = null,
  fieldPath: string | null = null): ImportIssue {
  return { code, severity: 'error', message, source, columnIndex, fieldPath };
}

function validInventorySnapshot(snapshot: InventorySnapshot): boolean {
  if (!Number.isSafeInteger(snapshot.inventoryRevision) || snapshot.inventoryRevision < 0
    || !Array.isArray(snapshot.compounds) || !Array.isArray(snapshot.items)
    || snapshot.compounds.length + snapshot.items.length > importLimits.rows) return false;
  const ids = new Set<string>();
  for (const compound of snapshot.compounds) {
    if (validateCompound(compound).status === 'error' || ids.has(compound.compoundId)) return false;
    ids.add(compound.compoundId);
  }
  return validateInventoryItems(snapshot.items, ids).status === 'success';
}

function workingStatus(issues: readonly ImportIssue[]): ImportRowStatus {
  if (issues.some(issue => issue.severity === 'error')) return 'blocked';
  if (issues.some(issue => issue.severity === 'review')) return 'review';
  return issues.some(issue => issue.severity === 'warning') ? 'warning' : 'ready';
}

export function filterImportRows(preview: ImportPreview, filters: {
  readonly sheetId?: string; readonly statuses?: readonly ImportRowStatus[]; readonly possibleDuplicate?: boolean;
} = {}): readonly ImportPreviewRow[] {
  const statuses = filters.statuses === undefined ? null : new Set(filters.statuses);
  return preview.rows.filter(row => (filters.sheetId === undefined || row.source.sheetId === filters.sheetId)
    && (statuses === null || statuses.has(row.status))
    && (filters.possibleDuplicate === undefined || filters.possibleDuplicate === (row.duplicateMatches.length > 0)));
}

/** 生成纯暂存预览。库存快照缺失时，仍可预览批内数据，跨库重复检查处于未知状态。 */
export async function previewImport(
  workbook: ParsedWorkbook, selections: readonly SheetSelection[], mappings: readonly FieldMapping[],
  inventorySnapshot: InventorySnapshot | null = null, decisionSet: ImportDecisionSet | null = null,
): Promise<ImportPreview> {
  const emptySource: ImportSourceCoordinate = { fileName: '', sheetId: null, sheetName: null, rowNumber: null };
  const failure = (issue: ImportIssue, sessionId = ''): ImportPreview => ({
    previewId: null, sessionId, inventoryRevision: null, inventoryCoverage: 'batch-only', rows: [], issues: [issue], stats: statsFor([], 0),
  });
  if (!hasSafeData(workbook) || !validParsedWorkbook(workbook)) {
    return failure(issueAt(emptySource, 'invalid-workbook', '工作簿结构无效或超出预览资源限制。'));
  }
  const fileSource = { ...emptySource, fileName: workbook.fileName };
  const sessionId = workbook.sessionId;
  if (!Array.isArray(selections) || !Array.isArray(mappings) || selections.length === 0
    || selections.length > importLimits.sheets || mappings.length > importLimits.sheets || !hasSafeData([selections, mappings])) {
    return failure(issueAt(fileSource, 'invalid-selection', '选表或映射配置无效。'), sessionId);
  }
  if (inventorySnapshot !== null && (!hasSafeData(inventorySnapshot) || !validInventorySnapshot(inventorySnapshot))) {
    return failure(issueAt(fileSource, 'invalid-inventory-snapshot', '库存快照无效，请重新加载。'), sessionId);
  }
  const inventoryRevision = inventorySnapshot?.inventoryRevision ?? null;
  const inventoryCoverage = inventorySnapshot ? 'snapshot' : 'batch-only';
  const sourceFileRows = workbook.sheets.reduce((total, sheet) => total + sheet.rowCount, 0);
  const issues: ImportIssue[] = [];
  if (!inventorySnapshot) issues.push({ ...issueAt(fileSource, 'inventory-snapshot-unavailable', '库存快照未提供，只检查批内候选。'), severity: 'info' });
  const sheets = new Map(workbook.sheets.map(sheet => [sheet.sheetId, sheet]));
  const selectionById = new Map<string, SheetSelection>();
  const mappingById = new Map<string, FieldMapping>();
  for (const selection of selections) {
    const sheet = selection && sheets.get(selection.sheetId);
    if (!sheet || selectionById.has(selection.sheetId) || !validSelection(selection, workbook, sheet)) {
      issues.push(issueAt({ ...fileSource, sheetId: sheet?.sheetId ?? null, sheetName: sheet?.sheetName ?? null },
        'invalid-selection', '工作表、表头或数据范围无效。'));
    } else {
      selectionById.set(selection.sheetId, selection);
    }
  }
  for (const mapping of mappings) {
    const sheet = mapping && sheets.get(mapping.sheetId);
    const source = { ...fileSource, sheetId: sheet?.sheetId ?? null, sheetName: sheet?.sheetName ?? null };
    if (!sheet || !selectionById.has(mapping.sheetId) || mappingById.has(mapping.sheetId)) {
      issues.push(issueAt(source, 'invalid-mapping', '映射必须唯一对应一张已选工作表。'));
      continue;
    }
    const problems = checkFieldMapping(mapping);
    if (problems.length) {
      for (const problem of problems) issues.push(issueAt(source, problem.code, '字段映射无效或存在冲突。', problem.columnIndex, problem.target));
      continue;
    }
    if (!mapping.columns.some((column: ColumnMapping) => column.target === 'name' || column.target === 'nameZh' || column.target === 'nameEn')) {
      issues.push(issueAt(source, 'missing-name-mapping', '至少映射一种名称字段。'));
      continue;
    }
    // 归一顺序，映射面板的展示顺序不参与指纹。
    mappingById.set(mapping.sheetId, { ...mapping, columns: [...mapping.columns].sort((a, b) => a.columnIndex - b.columnIndex) });
  }
  const plans = workbook.sheets.flatMap(sheet => {
    const selection = selectionById.get(sheet.sheetId);
    if (!selection) return [];
    const mapping = mappingById.get(sheet.sheetId);
    if (!mapping) {
      issues.push(issueAt({ ...fileSource, sheetId: sheet.sheetId, sheetName: sheet.sheetName }, 'incomplete-sheet-mapping', '该工作表缺少有效映射。'));
      return [];
    }
    return [{ sheet, selection, mapping }];
  });
  if (issues.some(issue => issue.severity === 'error')) {
    return { previewId: null, sessionId, inventoryRevision, inventoryCoverage, rows: [], issues, stats: statsFor([], 0, sourceFileRows) };
  }

  const compounds = compoundIndex(inventorySnapshot?.compounds ?? []);
  const duplicates = duplicateIndex();
  for (const item of inventorySnapshot?.items ?? []) {
    const key = duplicateKey(item, item.compoundId ? compounds.byId.get(item.compoundId) ?? null : null);
    if (key) duplicates.add(key.key, { kind: 'existing', inventoryItemId: item.inventoryItemId, reason: key.reason });
    const unscoped = item.laboratoryId === null ? unscopedBottleKey(item) : null;
    if (unscoped) duplicates.add(unscoped, { kind: 'existing', inventoryItemId: item.inventoryItemId, reason: 'bottle-label' });
  }
  const stagedRows: { rowKey: string; source: ImportSourceCoordinate; data: ReturnType<typeof stageRow>; duplicateKey: string | null }[] = [];
  let sourceRows = 0, projectedFields = 0;
  for (const { sheet, selection, mapping } of plans) {
    const selectedHeaders = new Set([selection.headerRow, ...selection.additionalHeaderRows ?? []]);
    const purityColumn = mapping.columns.find(column => column.target === 'purity')?.columnIndex;
    const purityLabels = purityColumn === undefined ? [] : sheet.rows.filter(row => selectedHeaders.has(row.rowNumber))
      .map(row => String(row.cells.find(cell => cell.columnIndex === purityColumn && cell.kind === 'text')?.raw ?? '').normalize('NFKC'));
    const purityHeaderClaim = purityLabels.some(label => /HPLC/i.test(label)) ? 'hplc-area-percent'
      : purityLabels.some(label => /\bassay\b/i.test(label)) ? 'assay-percent' : null;
    for (const row of sheet.rows) {
      if (row.rowNumber < selection.firstDataRow || (selection.lastDataRow !== null && row.rowNumber > selection.lastDataRow)) continue;
      sourceRows++;
      if (row.cells.every(cell => cell.kind === 'blank' || (typeof cell.raw === 'string' && !cell.raw.trim()))) continue;
      projectedFields += mapping.columns.length;
      const source = { ...fileSource, sheetId: sheet.sheetId, sheetName: sheet.sheetName, rowNumber: row.rowNumber };
      if (projectedFields > importLimits.cells) {
        return failure(issueAt(source, 'preview-field-limit', '映射后字段总数超限，请缩小数据范围或减少映射列。'), sessionId);
      }
      const rowKey = importPreviewRowKey(sessionId, sheet.sheetId, row.rowNumber);
      const data = stageRow(row, source, rowKey, selection, mapping, purityHeaderClaim);
      const key = data.item ? duplicateKey(data.item, data.identity, sheet.sheetId) : null;
      if (key) duplicates.add(key.key, { kind: 'batch', rowKey, reason: key.reason });
      stagedRows.push({ rowKey, source, data, duplicateKey: key?.key ?? null });
    }
  }

  const digest = previewFingerprint(['labstoich-import-preview-v1', workbook, plans.map(({ selection, mapping }) => [selection, mapping]), inventorySnapshot]);
  // 摘要完成前先复制人工决策，避免异步边界上的调用方编辑影响本次审查。
  const safeDecisionSet = decisionSet !== null && hasSafeData(decisionSet) ? structuredClone(decisionSet) : null;
  const previewId = await digest;
  const decisionById = new Map<string, ImportDecision>();
  if (decisionSet !== null) {
    if (!safeDecisionSet || safeDecisionSet.expectedPreviewId !== previewId) {
      issues.push(issueAt(fileSource, 'stale-preview', '预览已变化或决策来源无效，请重新确认。'));
    } else if (!Array.isArray(safeDecisionSet.decisions) || safeDecisionSet.decisions.length > stagedRows.length) {
      issues.push(issueAt(fileSource, 'invalid-decision', '决策列表无效。'));
    } else {
      const keys = new Set(stagedRows.map(row => row.rowKey));
      for (const decision of safeDecisionSet.decisions) {
        if (!decision || !keys.has(decision.rowKey) || decisionById.has(decision.rowKey)
          || (decision.action !== 'skip' && decision.action !== 'create-item')) {
          issues.push(issueAt(fileSource, 'invalid-decision', '决策应唯一关联本次预览中的行。'));
          decisionById.clear();
          break;
        }
        decisionById.set(decision.rowKey, decision);
      }
    }
  }

  const rows: ImportPreviewRow[] = stagedRows.map(({ rowKey, source, data, duplicateKey: key }) => {
    const duplicate = duplicates.find(key, rowKey, data.item ? unscopedBottleKey(data.item) : null);
    const compound = compounds.find(data.identity);
    const identityMatches = compound.matches.filter(match => match.reasons.some(reason => reason !== 'near-mw'));
    if (duplicate.matches.length) data.report('possible-duplicate', 'review', '存在同范围或库区未确认的疑似重复库存记录。');
    if (duplicate.truncated || compound.truncated) data.report('candidate-limit', 'review', '候选过多，列表仅显示前 20 项。');
    if (identityMatches.some(match => match.reasons.includes('cas') && !match.reasons.includes('name'))) {
      data.report('cas-name-review', 'review', 'CAS 候选名称与源行不同，确认前需核对身份。', 'cas');
    }
    if (identityMatches.some(match => match.conflicts.length)) data.report('identity-conflict', 'review', '候选存在 CAS、化学形态或 MW 证据冲突。');
    if (identityMatches.length > 1 || (compound.matches.length > 0 && identityMatches.length === 0)) {
      data.report('identity-review', 'review', '存在多个身份候选或只有近似 MW，需人工判断。');
    }
    const decision = decisionById.get(rowKey) ?? null;
    let associatedCompound = null;
    let confirmed = false;
    if (decision?.action === 'create-item' && data.item && workingStatus(data.issues) !== 'blocked') {
      const action = decision.compound;
      if (action?.action === 'create-compound' && action.identity && data.compoundCandidate) {
        associatedCompound = candidateCompound(data.compoundCandidate.compoundId, action.identity, data.ref);
      } else if (action?.action === 'link-existing') {
        const match = identityMatches.find(entry => entry.compoundId === action.compoundId);
        if (!match?.conflicts.length && match && !data.issues.some(issue =>
          ['invalid-cas-format', 'invalid-cas-checksum', 'solvation-unmodeled'].includes(issue.code))) {
          associatedCompound = compounds.byId.get(action.compoundId) ?? null;
        }
      }
      const acknowledgments = new Set(Array.isArray(decision.acknowledgedIssueCodes)
        ? decision.acknowledgedIssueCodes.filter(nonempty) : []);
      confirmed = (associatedCompound !== null || action?.action === 'leave-unlinked')
        && (duplicate.matches.length === 0 || nonempty(decision.independentBottleReason))
        && data.issues.every(issue => issue.severity === 'info' || acknowledgments.has(issue.code));
      if (!confirmed) data.report('decision-incomplete', 'review', '选择有效的身份处理方式，确认问题并在必要时填写独立瓶理由。');
    }
    const canImport = confirmed && !issues.some(issue => issue.severity === 'error');
    const density = data.densityFor(canImport ? associatedCompound : null);
    if (data.densityComplete && !density.densityBindingCandidate && decision?.action !== 'skip') {
      data.report('density-association-pending', 'info', '密度原文已保留，建立并确认化合物关联后才能生成瓶专属候选。', 'densityValue');
    }
    return {
      rowKey, source, fields: data.fields, locations: data.locations,
      compoundMatches: compound.matches, duplicateMatches: duplicate.matches,
      compoundCandidate: canImport && decision?.action === 'create-item' && decision.compound.action === 'create-compound'
        ? associatedCompound : data.compoundCandidate,
      itemCandidate: data.item && canImport ? linkedItem(data.item, associatedCompound) : data.item,
      ...density, issues: data.issues, status: workingStatus(data.issues), decision, canImport,
    };
  });
  return { previewId, sessionId, inventoryRevision, inventoryCoverage, rows, issues, stats: statsFor(rows, sourceRows, sourceFileRows) };
}
