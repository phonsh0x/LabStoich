import type { CompoundId, CompoundDataSource, CompoundValidationError, CompoundValidationErrorCode, VerificationStatus } from '../chemistry/types';

export type InventoryItemId = string;
export type InventoryVerificationStatus = Exclude<VerificationStatus, 'formula-calculated'>;
export interface InventoryLocation {
  readonly rawText: string | null;
  readonly room: string | null;
  readonly storage: string | null;
}
export type InventoryPurity =
  | { readonly kind: 'mass-percent' | 'hplc-area-percent' | 'assay-percent'; readonly value: number | null; readonly unit: 'percent'; readonly method: string | null }
  | { readonly kind: 'other'; readonly description: string };
export type InventoryDataField = 'inventoryItemId' | 'compoundId' | 'laboratoryId' | 'originalImportName' | 'location' | 'brand' | 'supplier' | 'specification' | 'batchNumber' | 'bottleNumber' | 'purity' | 'notes';
export type InventoryDataSource = Pick<CompoundDataSource, 'sourceId' | 'kind' | 'reference'> & {
  readonly fields: readonly [InventoryDataField, ...InventoryDataField[]];
  readonly importOrigin?: { readonly batchId: string; readonly sheetName: string | null; readonly rowNumber: number | null };
};
/** 独立库存瓶/份/记录；无CAS主键、投料模式或密度覆盖逻辑。 */
export interface InventoryItem {
  readonly inventoryItemId: InventoryItemId;
  /** 移出在库清单，保留瓶 ID、导入来源与回执。缺省表示在库。 */
  readonly archived?: true;
  readonly compoundId: CompoundId | null;
  readonly laboratoryId: string | null;
  readonly originalImportName?: string | null;
  readonly location?: InventoryLocation | null;
  readonly brand?: string | null;
  readonly supplier?: string | null;
  readonly specification?: string | null;
  readonly batchNumber?: string | null;
  readonly bottleNumber?: string | null;
  readonly purity?: InventoryPurity | null;
  readonly notes?: string | null;
  readonly verificationStatus: InventoryVerificationStatus;
  readonly dataSources: readonly [InventoryDataSource, ...InventoryDataSource[]];
}
export type InventoryValidationError = Omit<CompoundValidationError, 'code'> & {
  readonly code: CompoundValidationErrorCode | 'duplicate-inventory-item-id';
  readonly inventoryItemId: InventoryItemId | null;
};
export type InventoryItemValidationResult =
  | { readonly status: 'success'; readonly item: InventoryItem }
  | { readonly status: 'error'; readonly errors: readonly [InventoryValidationError, ...InventoryValidationError[]] };
export type InventoryItemsValidationResult =
  | { readonly status: 'success'; readonly items: readonly InventoryItem[] }
  | Extract<InventoryItemValidationResult, { status: 'error' }>;
