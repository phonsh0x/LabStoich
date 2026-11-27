import type { Compound, CompoundId, DensityReference } from '../chemistry/types';
import type { InventoryDensityBinding } from '../inventory/density-binding';
import type { InventoryItem, InventoryLocation } from '../inventory/types';
import type { CellValue, ImportSourceCoordinate, ParsedCell } from './types';

export const importFields = [
  'name', 'nameZh', 'nameEn', 'aliases', 'cas', 'averageMolarMass', 'saltForm', 'hydrationState', 'solvationState',
  'location', 'room', 'storage', 'brand', 'supplier', 'specification', 'batchNumber', 'bottleNumber', 'catalogNumber',
  'purity', 'purityMethod', 'densityValue', 'densityUnit', 'referenceTemperatureC', 'compositionCondition',
  'densitySource', 'densityVerificationClaim', 'notes',
] as const;
export type ImportField = typeof importFields[number];

export interface SheetSelection {
  readonly sessionId: string;
  readonly sheetId: string;
  readonly headerRow: number | null;
  /** 额外表头行的原始坐标，支持多层表头。 */
  readonly additionalHeaderRows?: readonly number[];
  readonly firstDataRow: number;
  readonly lastDataRow: number | null;
  readonly laboratoryId: string | null;
  readonly confirmedLocation: InventoryLocation | null;
}
export interface ColumnMapping {
  readonly target: ImportField;
  readonly columnIndex: number;
}
export interface FieldMapping {
  readonly sheetId: string;
  readonly columns: readonly ColumnMapping[];
  readonly averageMolarMassUnit?: 'g/mol' | null;
  readonly purityKind: 'mass-percent' | 'hplc-area-percent' | 'assay-percent' | 'unknown';
  readonly purityScale: 'percent' | 'fraction' | null;
  readonly densityUnit: 'g/mL' | null;
}
export interface ImportIssue {
  readonly code: string;
  readonly severity: 'info' | 'warning' | 'review' | 'error';
  readonly message: string;
  readonly source: ImportSourceCoordinate;
  readonly columnIndex: number | null;
  readonly fieldPath: string | null;
}
export interface FieldEvidence {
  readonly source: ImportSourceCoordinate;
  readonly target: ImportField;
  readonly columnIndex: number;
  readonly cell: ParsedCell | null;
  readonly raw: CellValue;
  readonly value: string | number | null;
  readonly unit: string | null;
  readonly state: 'missing' | 'valid' | 'invalid' | 'unconfirmed';
}
export interface InventorySnapshot {
  readonly inventoryRevision: number;
  readonly compounds: readonly Compound[];
  readonly items: readonly InventoryItem[];
}
export type CompoundIdentity = Pick<Compound,
  'preferredName' | 'nameZh' | 'nameEn' | 'aliases' | 'cas' | 'averageMolarMass' | 'chemicalForm'>;
export type ImportDecision =
  | { readonly rowKey: string; readonly action: 'skip' }
  | {
    readonly rowKey: string;
    readonly action: 'create-item';
    readonly compound: { readonly action: 'link-existing'; readonly compoundId: CompoundId }
      | { readonly action: 'create-compound'; readonly identity: CompoundIdentity }
      | { readonly action: 'leave-unlinked' };
    readonly acknowledgedIssueCodes: readonly string[];
    readonly independentBottleReason?: string;
  };
export interface ImportDecisionSet {
  readonly expectedPreviewId: string;
  readonly decisions: readonly ImportDecision[];
}
export interface CompoundMatch {
  readonly compoundId: CompoundId;
  readonly reasons: readonly ('name' | 'cas' | 'near-mw')[];
  readonly conflicts: readonly ('cas' | 'salt-form' | 'hydration' | 'molar-mass')[];
}
export type DuplicateMatch =
  | { readonly kind: 'batch'; readonly rowKey: string; readonly reason: 'bottle-label' | 'record-evidence' }
  | { readonly kind: 'existing'; readonly inventoryItemId: string; readonly reason: 'bottle-label' | 'record-evidence' };
export interface LocationEvidence {
  readonly origin: 'row' | 'confirmed-sheet' | 'sheet-suggestion' | 'notes';
  readonly location: InventoryLocation;
}
export type ImportRowStatus = 'ready' | 'warning' | 'review' | 'blocked';
export interface ImportPreviewRow {
  readonly rowKey: string;
  readonly source: ImportSourceCoordinate;
  readonly fields: readonly FieldEvidence[];
  readonly locations: readonly LocationEvidence[];
  readonly duplicateMatches: readonly DuplicateMatch[];
  readonly compoundMatches: readonly CompoundMatch[];
  readonly compoundCandidate: Compound | null;
  readonly itemCandidate: InventoryItem | null;
  readonly bottleDensityCandidate: DensityReference | null;
  readonly densityBindingCandidate: InventoryDensityBinding | null;
  readonly issues: readonly ImportIssue[];
  readonly status: ImportRowStatus;
  readonly decision: ImportDecision | null;
  readonly canImport: boolean;
}
export interface ImportPreviewStats {
  readonly sourceFileRows: number;
  readonly sourceRows: number;
  readonly previewRows: number;
  readonly validRows: number;
  readonly warningRows: number;
  readonly errorRows: number;
  readonly duplicateRows: number;
  readonly reviewRows: number;
  readonly suggestedNewCompounds: number;
  readonly suggestedNewItems: number;
  readonly suggestedSkippedRows: number;
  readonly confirmedRows: number;
}
export interface ImportPreview {
  readonly previewId: string | null;
  readonly sessionId: string;
  readonly inventoryRevision: number | null;
  readonly inventoryCoverage: 'snapshot' | 'batch-only';
  readonly rows: readonly ImportPreviewRow[];
  readonly issues: readonly ImportIssue[];
  readonly stats: ImportPreviewStats;
}

export type { ImportResult } from './commit-types';
