import type { FieldMapping, ImportDecision, ImportIssue, SheetSelection } from './preview-types';
import type { ParsedWorkbook } from './types';

export interface ImportCommitConfirmation {
  readonly requestId: string;
  readonly previewId: string;
  readonly expectedInventoryRevision: number;
  readonly workbook: ParsedWorkbook;
  readonly selections: readonly SheetSelection[];
  readonly mappings: readonly FieldMapping[];
  /** 每个预览数据行须明确新建或跳过。 */
  readonly decisions: readonly ImportDecision[];
}

export interface ImportCommitRequest extends ImportCommitConfirmation {
  readonly planFingerprint: string;
  readonly confirmationFingerprint: string;
}

export type ImportCommitRow =
  | { readonly sheetId: string; readonly rowNumber: number; readonly action: 'skip' }
  | { readonly sheetId: string; readonly rowNumber: number; readonly action: 'create-item';
      readonly inventoryItemId: string; readonly compoundId: string | null;
      readonly compoundAction: 'link-existing' | 'create-compound' | 'leave-unlinked';
      readonly acknowledgedIssueCodes: readonly string[]; readonly independentBottleReason: string | null };

/** 一并写入批次，确保重开后按提交时内容回执。 */
export interface ImportCommitRecord {
  readonly sessionId: string;
  readonly inventoryRevisionBefore: number;
  readonly inventoryRevisionAfter: number;
  readonly originCount: number;
  readonly rows: readonly ImportCommitRow[];
  readonly issues: readonly ImportIssue[];
}

export type ImportCommitErrorCode =
  | 'invalid-confirmation' | 'stale-inventory-revision' | 'stale-preview' | 'plan-changed' | 'plan-limit'
  | 'decision-required' | 'nothing-to-import' | 'invalid-reference' | 'request-conflict'
  | 'entity-id-conflict' | 'receipt-unavailable' | 'quota-exceeded' | 'transaction-failed'
  | 'storage-unavailable' | 'database-blocked' | 'database-incompatible' | 'storage-failed';

export interface ImportCommitFailure {
  readonly status: 'stale-preview' | 'failed';
  readonly requestId: string;
  readonly code: ImportCommitErrorCode;
  readonly message: string;
  readonly issues: readonly ImportIssue[];
}

export interface ImportCommitReceipt {
  readonly status: 'committed' | 'already-imported';
  /** 重试或同一计划复用时，均为首次成功的请求号。 */
  readonly requestId: string;
  readonly batchId: string;
  readonly planFingerprint: string;
  readonly importedAt: string;
  readonly inventoryRevisionBefore: number;
  readonly inventoryRevisionAfter: number;
  readonly compoundIds: readonly string[];
  readonly inventoryItemIds: readonly string[];
  readonly linkedCompoundIds: readonly string[];
  readonly skippedRowKeys: readonly string[];
  readonly counts: { readonly compounds: number; readonly items: number; readonly origins: number; readonly skipped: number };
  readonly rows: readonly ImportCommitRow[];
  readonly issues: readonly ImportIssue[];
}

export type ImportResult = ImportCommitReceipt | ImportCommitFailure;

export interface ImportPreparationSummary {
  readonly compounds: number;
  readonly items: number;
  readonly skipped: number;
  readonly sourceRows: number;
}

export type ImportPreparation = ImportResult | {
  readonly status: 'prepared';
  readonly request: ImportCommitRequest;
  readonly summary: ImportPreparationSummary;
};
