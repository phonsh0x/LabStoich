import { expectTypeOf, test } from 'vitest';
import type {
  AmountUnit,
  AverageMolarMass,
  CalculationError,
  CalculationInput,
  CalculationResult,
  ConcentrationUnit,
  EditableCalculationInput,
  MassUnit,
  VolumeUnit,
} from '../../src/calculator/types';

// 仅虚构的类型消费样例，不是计算器输出，也不包含化学品或库存。
const editable = {
  baseReagentId: null,
  baseMass: { value: '', unit: 'mg' },
  reagents: [{
    id: 'row-1', equivalents: '1.05', averageMolarMass: '',
    purityPercent: '', densityGPerMl: '',
  }],
} as const satisfies EditableCalculationInput;

const input = {
  baseReagentId: 'row-1', baseMassMg: 0,
  reagents: [{
    id: 'row-1', equivalents: 1.05,
    averageMolarMass: { kind: 'average', value: null, unit: 'g/mol' },
    purityFraction: 1, densityGPerMl: null,
  }],
} as const satisfies CalculationInput;

test('编辑字符串不能直接作为标准单位数值；未知必须显式null', () => {
  expectTypeOf(editable).toMatchTypeOf<EditableCalculationInput>();
  expectTypeOf(input).toMatchTypeOf<CalculationInput>();
  // @ts-expect-error 编辑层不是数值层，禁止直接传给未来计算器。
  expectTypeOf(editable).toMatchTypeOf<CalculationInput>();
  // @ts-expect-error 未提供的质量必须为null，不能省略或使用undefined。
  expectTypeOf({ ...input, baseMassMg: undefined }).toMatchTypeOf<CalculationInput>();
  // @ts-expect-error 数值层不接受字符串质量。
  expectTypeOf({ ...input, baseMassMg: '0' }).toMatchTypeOf<CalculationInput>();
});

test('公开单位契约拒绝混用质量、体积和显示用符号', () => {
  expectTypeOf<'g'>().toMatchTypeOf<MassUnit>();
  expectTypeOf<'umol'>().toMatchTypeOf<AmountUnit>();
  expectTypeOf<'uL'>().toMatchTypeOf<VolumeUnit>();
  expectTypeOf<'mM'>().toMatchTypeOf<ConcentrationUnit>();
  // @ts-expect-error 体积单位不是质量单位。
  expectTypeOf<'mL'>().toMatchTypeOf<MassUnit>();
  // @ts-expect-error 接口用ASCII，显示用µmol不直接进入单位契约。
  expectTypeOf<'µmol'>().toMatchTypeOf<AmountUnit>();
});

test('平均摩尔质量契约拒绝单同位素精确质量', () => {
  expectTypeOf(input.reagents[0].averageMolarMass).toMatchTypeOf<AverageMolarMass>();
  // @ts-expect-error 即使数值类型相同，质量种类和单位不同也不能替代。
  expectTypeOf<{ kind: 'monoisotopic'; value: number; unit: 'Da' }>().toMatchTypeOf<AverageMolarMass>();
});

test('失败必须有错误，成功必须有行；status决定可读取字段', () => {
  const failure = {
    status: 'error', errors: [{ code: 'required', field: 'averageMolarMass', reagentId: 'row-1' }],
  } as const satisfies CalculationResult;
  const success = {
    status: 'success', baseReagentId: 'row-1', baseAmountMmol: 0,
    reagents: [{ id: 'row-1', amountMmol: 0, massMg: 0, volumeUl: null }],
  } as const satisfies CalculationResult;
  // @ts-expect-error 空错误列表不能伪装成失败结果。
  expectTypeOf<{ status: 'error'; errors: readonly [] }>().toMatchTypeOf<CalculationResult>();
  // @ts-expect-error 成功结果至少包含一行。
  expectTypeOf<{ status: 'success'; baseReagentId: string; baseAmountMmol: number; reagents: readonly [] }>().toMatchTypeOf<CalculationResult>();

  function consume(result: CalculationResult): void {
    if (result.status === 'error') {
      expectTypeOf(result.errors[0]).toEqualTypeOf<CalculationError>();
      // @ts-expect-error 失败分支不能读取陈旧计算值。
      void result.reagents;
    } else {
      expectTypeOf(result.reagents[0].volumeUl).toEqualTypeOf<number | null>();
      // @ts-expect-error 成功分支没有错误列表。
      void result.errors;
    }
  }
  consume(failure);
  consume(success);
});

test('number类型仍需运行时验证，不能冒称已拒绝负值或NaN', () => {
  expectTypeOf({ ...input, baseMassMg: -1 }).toMatchTypeOf<CalculationInput>();
  expectTypeOf({ ...input, baseMassMg: Number.NaN }).toMatchTypeOf<CalculationInput>();
  expectTypeOf({ ...input, baseMassMg: Number.POSITIVE_INFINITY }).toMatchTypeOf<CalculationInput>();
});
