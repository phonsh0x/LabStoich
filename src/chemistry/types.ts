import type { AverageMolarMass } from '../calculator/types';

export type CompoundId = string;
export type VerificationStatus = 'external-verified' | 'formula-calculated' | 'user-input' | 'unverified' | 'conflict';
export type DataSourceKind = 'external-reference' | 'user-input' | 'formula-calculation';
export type CompoundDataField = 'preferredName' | 'nameZh' | 'nameEn' | 'abbreviation' | 'aliases' | 'cas' | 'molecularFormula' | 'averageMolarMass' | 'monoisotopicMass' | 'chemicalForm' | 'catalogCategories';

export interface CompoundDataSource {
  readonly sourceId: string;
  readonly kind: DataSourceKind;
  /** URL、文献定位、手录依据或计算方法；验证器不访问或核实此内容。 */
  readonly reference: string;
  readonly fields: readonly [CompoundDataField, ...CompoundDataField[]];
}
export interface MonoisotopicMass {
  readonly kind: 'monoisotopic';
  readonly value: number | null;
  readonly unit: 'Da';
}
/** 仅化学身份，不包含瓶、实验模式、纯度或密度记录。 */
export interface Compound {
  readonly compoundId: CompoundId;
  readonly preferredName: string;
  readonly nameZh?: string | null;
  readonly nameEn?: string | null;
  readonly abbreviation?: string | null;
  readonly aliases: readonly string[];
  readonly catalogCategories?: readonly string[];
  readonly cas?: string | null;
  readonly molecularFormula?: string | null;
  readonly averageMolarMass?: AverageMolarMass | null;
  readonly monoisotopicMass?: MonoisotopicMass | null;
  readonly chemicalForm: { readonly saltForm: string | null; readonly hydrationState: string | null };
  readonly verificationStatus: VerificationStatus;
  readonly dataSources: readonly [CompoundDataSource, ...CompoundDataSource[]];
}
export type CompoundValidationErrorCode = 'required' | 'invalid-type' | 'invalid-value' | 'not-finite' | 'out-of-range' | 'invalid-unit' | 'invalid-mass-kind' | 'unexpected-field' | 'invalid-cas' | 'invalid-reference' | 'inconsistent-verification';
export interface CompoundValidationError {
  readonly code: CompoundValidationErrorCode;
  readonly path: string;
  readonly compoundId: CompoundId | null;
}
export type CompoundValidationResult =
  | { readonly status: 'success'; readonly compound: Compound }
  | { readonly status: 'error'; readonly errors: readonly [CompoundValidationError, ...CompoundValidationError[]] };

export type DensityReferenceId = string;
export type DensityReferenceField = 'value' | 'referenceTemperatureC' | 'compositionCondition' | 'applicableTemperatureRangeC';
/** 复用来源骨架和分类，不能把Compound字段列表用于密度。 */
export type DensityDataSource = Pick<CompoundDataSource, 'sourceId' | 'kind' | 'reference'> & {
  readonly fields: readonly [DensityReferenceField, ...DensityReferenceField[]];
  readonly sourceUrl?: string | null;
};
export interface DensityReference {
  readonly id: DensityReferenceId;
  readonly compoundId: CompoundId;
  readonly value: number;
  readonly unit: 'g/mL';
  readonly referenceTemperatureC: number | null;
  readonly dataSources: readonly [DensityDataSource, ...DensityDataSource[]];
  readonly verificationStatus: VerificationStatus;
  readonly compositionCondition: string | null;
  readonly applicableTemperatureRangeC: { readonly min: number; readonly max: number } | null;
  readonly notes: string | null;
}
export type DensityReferenceValidationError = CompoundValidationError & { readonly densityReferenceId: DensityReferenceId | null };
export type DensityReferenceValidationResult =
  | { readonly status: 'success'; readonly densityReference: DensityReference }
  | { readonly status: 'error'; readonly errors: readonly [DensityReferenceValidationError, ...DensityReferenceValidationError[]] };
