/** 计算契约；仅导出类型，不解析、验证、计算或格式化。参见 docs/DATA_MODEL.md。 */
export type ReagentId = string;

/** 持久化/接口采用ASCII单位；UI分别显示µmol、µL。 */
export type MassUnit = 'mg' | 'g';
export type AmountUnit = 'mmol' | 'umol';
export type VolumeUnit = 'uL' | 'mL';
export type ConcentrationUnit = 'M' | 'mM';

/** 平均摩尔质量，不能传入单同位素精确质量（monoisotopic/Da）。 */
export interface AverageMolarMass {
  readonly kind: 'average';
  readonly value: number | null;
  readonly unit: 'g/mol';
}

/** 编辑状态保留字符串；投料计算的有效纯度由 resolveCalculationPurity 解析。 */
export interface EditableReagentInput {
  readonly id: ReagentId;
  readonly equivalents: string;
  readonly averageMolarMass: string;
  readonly purityPercent: string;
  readonly densityGPerMl: string;
}

export interface EditableCalculationInput {
  readonly baseReagentId: ReagentId | null;
  readonly baseMass: {
    readonly value: string;
    readonly unit: MassUnit;
  };
  readonly reagents: readonly EditableReagentInput[];
}

/** 数值层不代表已验证；null为未知，有限性/范围/ID规则须由未来验证器检查。 */
export interface ReagentCalculationInput {
  readonly id: ReagentId;
  readonly equivalents: number | null;
  readonly averageMolarMass: AverageMolarMass;
  readonly purityFraction: number | null;
  readonly densityGPerMl: number | null;
}

export interface CalculationInput {
  readonly baseReagentId: ReagentId | null;
  /** 标准单位mg；有限且>=0。 */
  readonly baseMassMg: number | null;
  readonly reagents: readonly ReagentCalculationInput[];
}

export type CalculationErrorCode =
  | 'required'
  | 'not-finite'
  | 'out-of-range'
  | 'empty-reagents'
  | 'duplicate-reagent-id'
  | 'base-not-found'
  | 'numeric-overflow'
  | 'numeric-underflow'
  | 'invalid-type'
  | 'invalid-unit'
  | 'invalid-mass-kind'
  | 'unconfirmed-purity-kind'
  | 'unexpected-field';

export type CalculationErrorField =
  | 'input'
  | 'baseReagentId'
  | 'baseMassMg'
  | 'baseAmountMmol'
  | 'amountMmol'
  | 'massValue'
  | 'massUnit'
  | 'targetMassUnit'
  | 'volumeValue'
  | 'volumeUnit'
  | 'targetVolumeUnit'
  | 'reagents'
  | 'id'
  | 'equivalents'
  | 'averageMolarMass'
  | 'massPurityPercent'
  | 'purityFraction'
  | 'densityGPerMl';

export interface CalculationError {
  readonly code: CalculationErrorCode;
  readonly field: CalculationErrorField;
  /** 整体错误为null；行错误指向快照内的行ID，不是库存瓶ID。 */
  readonly reagentId: ReagentId | null;
  /** 验证器始终提供精确路径，例如reagents[1].averageMolarMass.unit。 */
  readonly path?: string;
}

export interface ReagentCalculationResult {
  readonly id: ReagentId;
  readonly amountMmol: number;
  readonly massMg: number;
  /** 没有密度则没有体积，使用null；不是0或NaN。 */
  readonly volumeUl: number | null;
}

/** error不带部分结果；success中的数值必须由未来计算器保证有限且非负。 */
export type CalculationResult =
  | {
      readonly status: 'success';
      readonly baseReagentId: ReagentId;
      readonly baseAmountMmol: number;
      readonly reagents: readonly [ReagentCalculationResult, ...ReagentCalculationResult[]];
    }
  | {
      readonly status: 'error';
      readonly errors: readonly [CalculationError, ...CalculationError[]];
    };

/** 验证成功只提供输入，不是带计算值的CalculationResult成功分支。 */
export type CalculationValidationResult =
  | { readonly status: 'success'; readonly input: CalculationInput }
  | Extract<CalculationResult, { readonly status: 'error' }>;

/** 仅物质的量阶段；不伪造尚未计算的质量/体积。失败分支与完整计算共享。 */
export type AmountCalculationResult =
  | {
      readonly status: 'success';
      readonly baseReagentId: ReagentId;
      readonly baseAmountMmol: number;
      readonly reagents: readonly [
        Pick<ReagentCalculationResult, 'id' | 'amountMmol'>,
        ...Pick<ReagentCalculationResult, 'id' | 'amountMmol'>[],
      ];
    }
  | Extract<CalculationResult, { readonly status: 'error' }>;

/** 独立质量量值；不关联MW、物质的量或库存。 */
export interface MassQuantity {
  readonly value: number;
  readonly unit: MassUnit;
}
export type MassConversionResult =
  | { readonly status: 'success'; readonly mass: MassQuantity }
  | Extract<CalculationResult, { readonly status: 'error' }>;

/** 单量物质的量结果，目前输出仅mmol，不表示支持umol输入转换。 */
export type MolarAmountResult =
  | { readonly status: 'success'; readonly amount: { readonly value: number; readonly unit: Extract<AmountUnit, 'mmol'> } }
  | Extract<CalculationResult, { readonly status: 'error' }>;

export type CalculationPurityKind = 'mass-percent' | 'hplc-area-percent' | 'assay-percent' | 'other' | 'unknown';
export type PurityAssumption = 'missing' | 'non-mass-indicator';

/** 仅描述本次计算采用的百分数和依据，无库存核验含义。 */
export type CalculationPurityResult =
  | { readonly status: 'provided'; readonly effectivePercent: number }
  | { readonly status: 'assumed'; readonly effectivePercent: 100; readonly reason: PurityAssumption }
  | Extract<CalculationResult, { readonly status: 'error' }>;

/** 使用明确传入的有效质量百分数。 */
export type WeighingMassResult =
  | { readonly status: 'success'; readonly requiredWeighingMass: MassQuantity }
  | Extract<CalculationResult, { readonly status: 'error' }>;
export type EffectiveMassResult =
  | { readonly status: 'success'; readonly effectiveMass: MassQuantity }
  | Extract<CalculationResult, { readonly status: 'error' }>;
export type EffectiveAmountResult =
  | { readonly status: 'success'; readonly effectiveAmount: Extract<MolarAmountResult, { status: 'success' }>['amount'] }
  | Extract<CalculationResult, { readonly status: 'error' }>;

/** 实际液体体积；单位复用现有ASCII标识，不是中文显示文本。 */
export interface VolumeQuantity {
  readonly value: number;
  readonly unit: VolumeUnit;
}
export type VolumeConversionResult =
  | { readonly status: 'success'; readonly volume: VolumeQuantity }
  | Extract<CalculationResult, { readonly status: 'error' }>;
