import type { Compound, DensityReference } from '../chemistry/types';
import type { InventorySnapshot } from '../import/preview-types';
import type { InventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryItem } from '../inventory/types';
import type { ImportBatch, ImportRowOrigin } from './inventory-records';

export type { ImportBatch, ImportEntity, ImportOriginField, ImportRowOrigin } from './inventory-records';

export interface InventoryArchive extends InventorySnapshot {
  readonly schemaVersion: 1;
  readonly densityReferences: readonly DensityReference[];
  readonly densityBindings: readonly InventoryDensityBinding[];
  readonly batches: readonly ImportBatch[];
  readonly origins: readonly ImportRowOrigin[];
}

/** 只含数据，不暴露 IDBObjectStore 或任意用户回调。调用方先完成异步计划构造。 */
export interface InventoryWritePlan {
  readonly expectedInventoryRevision: number;
  readonly addCompounds?: readonly Compound[];
  readonly updateCompounds?: readonly Compound[];
  readonly deleteCompoundIds?: readonly string[];
  readonly addItems?: readonly InventoryItem[];
  readonly updateItems?: readonly InventoryItem[];
  readonly addDensityReferences?: readonly DensityReference[];
  readonly addDensityBindings?: readonly InventoryDensityBinding[];
  readonly addBatch?: ImportBatch;
  readonly addOrigins?: readonly ImportRowOrigin[];
}

export class InventoryStoreError extends Error {
  constructor(readonly code: 'stale-revision' | 'invalid-record' | 'not-found' | 'id-conflict'
    | 'referenced-compound' | 'provenance-conflict' | 'schema-incompatible' | 'revision-exhausted'
    | 'quota-exceeded' | 'transaction-failed',
    message: string, readonly path: string | null = null, cause?: unknown) {
    super(message, { cause });
  }
}
