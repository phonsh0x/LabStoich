import { DatabaseOpenError } from '../storage/database';
import { fieldsOnly, id, natural, validImportBatch } from '../storage/inventory-records';
import type { InventoryRepository } from '../storage/inventory-repository';
import { InventoryStoreError, type ImportBatch } from '../storage/inventory-types';
import { buildImportWritePlan, selectedSheets } from './commit-plan';
import type { ImportCommitConfirmation, ImportCommitErrorCode, ImportCommitFailure, ImportCommitReceipt,
  ImportCommitRequest, ImportPreparation, ImportResult } from './commit-types';
import { importLimits } from './limits';
import { importPreviewRowKey, previewImport } from './preview';
import { hasSafeData, previewFingerprint, validParsedWorkbook } from './preview-input';
import type { ImportDecision, ImportIssue, ImportPreview } from './preview-types';

export type * from './commit-types';

type Repository = Pick<InventoryRepository, 'getSnapshot' | 'writeInventory' | 'getBatchByRequestId' | 'getBatchByPlanFingerprint'>;
type CommitInput = ImportCommitConfirmation | ImportCommitRequest;
const sha256 = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);

const messages: Record<ImportCommitErrorCode, string> = {
  'invalid-confirmation': '确认请求无效，请检查源文件、配置和人工决定。',
  'stale-inventory-revision': '库存已变化，请重新生成预览并确认。',
  'stale-preview': '预览与当前源文件或配置不一致，请重新预览并确认。',
  'plan-changed': '确认内容在准备后已变更，请重新确认导入计划。',
  'plan-limit': '本批提交及来源证据超出存储计划上限，请缩小本次确认范围。',
  'decision-required': '还有记录需要明确处理或确认问题。',
  'nothing-to-import': '没有可以提交的库存记录。',
  'invalid-reference': '化合物关联或正式实体无效，请检查本次决定。',
  'request-conflict': '该请求号已用于不同的导入计划。',
  'entity-id-conflict': '正式记录 ID 与已存在的数据冲突，库存保持原状。',
  'receipt-unavailable': '已有匹配批次，且缺少完整的提交回执。请查验该批次，避免重复导入。',
  'quota-exceeded': '浏览器存储空间不足，未提交的库存已回滚。',
  'transaction-failed': '库存事务未完成，未提交的写入已回滚。',
  'storage-unavailable': '浏览器本地存储不可用，请检查存储权限。',
  'database-blocked': '本地数据库打开超时或被旧标签页阻塞，请关闭旧页后重试。',
  'database-incompatible': '本地数据库版本不兼容，请使用兼容的 LabStoich 版本。',
  'storage-failed': '无法完成本地数据库操作。重试前请使用原请求号核对回执。',
};

function failure(requestId: string, code: ImportCommitErrorCode, issues: readonly ImportIssue[] = []): ImportCommitFailure {
  const stale = code === 'stale-inventory-revision' || code === 'stale-preview' || code === 'plan-changed';
  return { status: stale ? 'stale-preview' : 'failed', requestId, code, message: messages[code], issues };
}

function storageFailure(requestId: string, error: unknown): ImportCommitFailure {
  if (error instanceof DatabaseOpenError) {
    switch (error.code) {
      case 'unavailable': return failure(requestId, 'storage-unavailable');
      case 'blocked': case 'timeout': return failure(requestId, 'database-blocked');
      case 'incompatible': return failure(requestId, 'database-incompatible');
      default: return failure(requestId, 'storage-failed');
    }
  }
  if (error instanceof InventoryStoreError) {
    switch (error.code) {
      case 'stale-revision': return failure(requestId, 'stale-inventory-revision');
      case 'schema-incompatible': return failure(requestId, 'database-incompatible');
      case 'id-conflict': return failure(requestId, 'entity-id-conflict');
      case 'not-found': return failure(requestId, 'invalid-reference');
      case 'invalid-record': return failure(requestId, error.path === 'inventoryWritePlan' ? 'plan-limit' : 'invalid-reference');
      case 'quota-exceeded': return failure(requestId, 'quota-exceeded');
      case 'transaction-failed': return failure(requestId, 'transaction-failed');
      default: return failure(requestId, 'storage-failed');
    }
  }
  return failure(requestId, 'storage-failed');
}

function receipt(batch: ImportBatch, status: ImportCommitReceipt['status']): ImportResult {
  const committed = batch.commit;
  if (!committed || !validImportBatch(batch)) return failure(batch.requestId, 'receipt-unavailable');
  const { createdCompoundIds: compoundIds, createdInventoryItemIds: inventoryItemIds, linkedCompoundIds, skippedRowCount } = batch.summary;
  const { inventoryRevisionBefore, inventoryRevisionAfter, rows, originCount, issues, sessionId } = committed;
  return {
    status, requestId: batch.requestId, batchId: batch.batchId, planFingerprint: batch.planFingerprint, importedAt: batch.importedAt,
    inventoryRevisionBefore, inventoryRevisionAfter, compoundIds, inventoryItemIds, linkedCompoundIds,
    skippedRowKeys: rows.flatMap(row => row.action === 'skip' ? [importPreviewRowKey(sessionId, row.sheetId, row.rowNumber)] : []),
    counts: { compounds: compoundIds.length, items: inventoryItemIds.length, origins: originCount, skipped: skippedRowCount },
    rows, issues,
  };
}

function decisionCoordinate(decision: ImportDecision, sessionId: string): [string, number] | null {
  if (!decision || typeof decision.rowKey !== 'string') return null;
  let key: unknown;
  try { key = JSON.parse(decision.rowKey); } catch { return null; }
  if (!Array.isArray(key) || key.length !== 3 || key[0] !== sessionId || !id(key[1]) || !natural(key[2]) || key[2] < 1
    || importPreviewRowKey(sessionId, key[1], key[2]) !== decision.rowKey) return null;
  if (decision.action === 'skip') return fieldsOnly(decision, ['rowKey', 'action']) ? [key[1], key[2]] : null;
  if (decision.action !== 'create-item'
    || !fieldsOnly(decision, ['rowKey', 'action', 'compound', 'acknowledgedIssueCodes', 'independentBottleReason'])
    || !Array.isArray(decision.acknowledgedIssueCodes) || !decision.acknowledgedIssueCodes.every(id)
    || (decision.independentBottleReason !== undefined && !id(decision.independentBottleReason))) return null;
  const identity = decision.compound;
  switch (identity?.action) {
    case 'leave-unlinked': if (!fieldsOnly(identity, ['action'])) return null; break;
    case 'link-existing': if (!fieldsOnly(identity, ['action', 'compoundId']) || !id(identity.compoundId)) return null; break;
    case 'create-compound':
      if (!fieldsOnly(identity, ['action', 'identity']) || !fieldsOnly(identity.identity, [
        'preferredName', 'nameZh', 'nameEn', 'aliases', 'cas', 'averageMolarMass', 'chemicalForm',
      ])) return null;
      break;
    default: return null;
  }
  return [key[1], key[2]];
}

async function identify(input: CommitInput, checkConfirmation: boolean) {
  const safe = hasSafeData(input);
  const requestId = safe && id(input?.requestId) ? input.requestId : '';
  if (!requestId || !sha256(input.previewId) || !natural(input.expectedInventoryRevision)
    || !validParsedWorkbook(input.workbook) || !Array.isArray(input.selections) || !Array.isArray(input.mappings)
    || !Array.isArray(input.decisions) || input.decisions.length > importLimits.rows
    || input.selections.length === 0 || input.selections.length > importLimits.sheets
    || input.mappings.length !== input.selections.length) return failure(requestId, 'invalid-confirmation');

  // 在首次 await 前捕获快照。后续调用方编辑不会改变这次重验的内容。
  const request = structuredClone(input);
  const { workbook, selections, mappings, decisions } = request;
  const csv = workbook.csvOptions;
  if (workbook.format === 'xlsx' ? csv !== null : !csv || !['utf-8', 'gbk', 'gb18030'].includes(csv.encoding)
    || ![',', ';', '\t'].includes(csv.delimiter) || workbook.sheets.length !== 1) return failure(requestId, 'invalid-confirmation');
  if (selections.some(entry => !entry || entry.sessionId !== workbook.sessionId)
    || mappings.some(entry => !entry || !Array.isArray(entry.columns) || entry.columns.some(column => !column))) {
    return failure(requestId, 'invalid-confirmation');
  }
  const sheets = selectedSheets(workbook, selections, mappings);
  if (sheets.length !== selections.length) return failure(requestId, 'invalid-confirmation');
  const order = new Map(sheets.map((sheet, index) => [sheet.selection.sheetId, index]));
  const seen = new Set<string>();
  const normalized = [];
  for (const decision of decisions) {
    const coordinate = decisionCoordinate(decision, workbook.sessionId);
    if (!coordinate || !order.has(coordinate[0]) || seen.has(decision.rowKey)) return failure(requestId, 'invalid-confirmation');
    seen.add(decision.rowKey);
    const [sheetId, rowNumber] = coordinate;
    const { rowKey: _rowKey, ...action } = decision;
    const content = action.action === 'skip' ? action : {
      ...action, acknowledgedIssueCodes: [...new Set(action.acknowledgedIssueCodes)].sort(),
      independentBottleReason: action.independentBottleReason ?? null,
    };
    normalized.push({ sheetId, rowNumber, content });
  }
  normalized.sort((a, b) => order.get(a.sheetId)! - order.get(b.sheetId)! || a.rowNumber - b.rowNumber);
  const { sessionId: _sessionId, ...source } = workbook;
  const planFingerprint = await previewFingerprint(['labstoich-inventory-plan-v1', source, sheets, normalized]);
  const confirmationFingerprint = await previewFingerprint(['labstoich-inventory-confirmation-v1',
    requestId, request.previewId, request.expectedInventoryRevision, planFingerprint]);
  const validToken = !checkConfirmation || ('planFingerprint' in request && request.planFingerprint === planFingerprint
    && request.confirmationFingerprint === confirmationFingerprint);
  return { request, sheets, planFingerprint, confirmationFingerprint, validToken };
}

export function createImportCommitService(repository: Repository) {
  async function findReceipt(requestId: string, planFingerprint?: string): Promise<ImportResult | null> {
    const prior = await repository.getBatchByRequestId(requestId);
    if (prior) {
      if (planFingerprint !== undefined && prior.planFingerprint !== planFingerprint) return failure(requestId, 'request-conflict');
      return receipt(prior, 'already-imported');
    }
    if (planFingerprint === undefined) return null;
    const matching = await repository.getBatchByPlanFingerprint(planFingerprint);
    return matching ? receipt(matching, 'already-imported') : null;
  }

  async function checkPreview(input: ImportCommitConfirmation): Promise<ImportPreview | ImportCommitFailure> {
    const snapshot = await repository.getSnapshot();
    const { requestId, expectedInventoryRevision, previewId, workbook, selections, mappings, decisions } = input;
    if (expectedInventoryRevision !== snapshot.inventoryRevision) return failure(requestId, 'stale-inventory-revision');
    const preview = await previewImport(workbook, selections, mappings, snapshot, { expectedPreviewId: previewId, decisions });
    if (preview.previewId !== previewId || preview.issues.some(issue => issue.code === 'stale-preview')) {
      return failure(requestId, 'stale-preview', preview.issues);
    }
    if (preview.issues.some(issue => issue.severity === 'error')) return failure(requestId, 'invalid-confirmation', preview.issues);
    const incomplete = preview.rows.filter(row => !row.decision || (row.decision.action === 'create-item' && !row.canImport));
    if (incomplete.length) {
      const issues: ImportIssue[] = incomplete.flatMap(row => [
        ...row.issues,
        { code: 'decision-required', severity: 'error', message: messages['decision-required'],
          source: row.source, columnIndex: null, fieldPath: null },
      ]);
      const invalidReference = incomplete.some(row => {
        const decision = row.decision;
        if (decision?.action !== 'create-item' || decision.compound.action !== 'link-existing') return false;
        const id = decision.compound.compoundId;
        return !row.compoundMatches.some(match => match.compoundId === id && match.conflicts.length === 0
          && match.reasons.some(reason => reason !== 'near-mw'))
          || row.issues.some(issue => ['invalid-cas-format', 'invalid-cas-checksum', 'solvation-unmodeled'].includes(issue.code));
      });
      return failure(requestId, invalidReference ? 'invalid-reference' : 'decision-required', issues);
    }
    if (!preview.rows.some(row => row.canImport)) return failure(requestId, 'nothing-to-import');
    return preview;
  }

  async function prepareImportCommit(input: ImportCommitConfirmation): Promise<ImportPreparation> {
    let requestId = '';
    try {
      const identified = await identify(input, false);
      if ('status' in identified) return identified;
      const { request, planFingerprint, confirmationFingerprint } = identified;
      requestId = request.requestId;
      const old = await findReceipt(requestId, planFingerprint);
      if (old) return old;
      const checked = await checkPreview(request);
      if ('status' in checked) {
        if (checked.code === 'stale-inventory-revision') return await findReceipt(requestId, planFingerprint) ?? checked;
        return checked;
      }
      const { confirmedRows, suggestedNewCompounds } = checked.stats;
      return {
        status: 'prepared', request: { ...request, planFingerprint, confirmationFingerprint },
        summary: { compounds: suggestedNewCompounds, items: confirmedRows,
          skipped: checked.rows.length - confirmedRows, sourceRows: checked.rows.length },
      };
    } catch (error) { return storageFailure(requestId, error); }
  }

  async function commitImport(input: ImportCommitRequest): Promise<ImportResult> {
    let requestId = '';
    try {
      const identified = await identify(input, true);
      if ('status' in identified) return identified;
      const { request, sheets, planFingerprint, validToken } = identified;
      requestId = request.requestId;
      if (!validToken) {
        const prior = await repository.getBatchByRequestId(requestId);
        return failure(requestId, prior && prior.planFingerprint !== planFingerprint ? 'request-conflict' : 'plan-changed');
      }
      const old = await findReceipt(requestId, planFingerprint);
      if (old) return old;
      const checked = await checkPreview(request);
      if ('status' in checked) {
        if (checked.code === 'stale-inventory-revision') return await findReceipt(requestId, planFingerprint) ?? checked;
        return checked;
      }
      const plan = buildImportWritePlan(request.workbook, sheets, checked, requestId, planFingerprint,
        request.expectedInventoryRevision, new Date().toISOString());
      // 预检持久化回执，防止写入成功后发现无法构造可返回的结果。
      const result = receipt(plan.addBatch, 'committed');
      if (result.status !== 'committed') return failure(requestId, 'invalid-confirmation', checked.issues);
      try { await repository.writeInventory(plan); }
      catch (error) {
        if (error instanceof InventoryStoreError && (error.code === 'stale-revision' || error.code === 'id-conflict')) {
          return await findReceipt(requestId, planFingerprint) ?? storageFailure(requestId, error);
        }
        return storageFailure(requestId, error);
      }
      return result;
    } catch (error) { return storageFailure(requestId, error); }
  }

  async function getImportCommitResult(requestId: string, planFingerprint?: string): Promise<ImportResult | null> {
    if (!id(requestId) || (planFingerprint !== undefined && !sha256(planFingerprint))) return failure('', 'invalid-confirmation');
    try { return await findReceipt(requestId, planFingerprint); }
    catch (error) { return storageFailure(requestId, error); }
  }

  return { prepareImportCommit, commitImport, getImportCommitResult };
}
