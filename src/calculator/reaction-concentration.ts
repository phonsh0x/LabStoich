import { quantity, ratio } from './quantities';

export const reactionVolumeLabels = { final: '最终体系总体积', solvent: '文献约定溶剂投料体积' } as const;
export interface ReactionConcentrationTarget {
  basis: keyof typeof reactionVolumeLabels;
  kind: 'molar' | 'volume';
  value: number;
}

export function reactionConcentration(mmol: number, target: ReactionConcentrationTarget, liquidVolumesMl: readonly number[] | null = null) {
  quantity(mmol, '参考底物物质的量');
  quantity(target.value, '目标浓度或体积');
  if ((target.basis !== 'final' && target.basis !== 'solvent') || (target.kind !== 'molar' && target.kind !== 'volume')) {
    throw new Error('反应浓度口径无效');
  }
  if (target.basis === 'solvent' && liquidVolumesMl !== null) throw new Error('文献溶剂投料口径不适用最终体积加和');
  // 数值上 mmol/mL 等于 mol/L。
  const molar = target.kind === 'molar' ? target.value : ratio([mmol], [target.value]);
  const volumeMl = target.kind === 'volume' ? target.value : ratio([mmol], [target.value]);
  const liquidMl = liquidVolumesMl === null ? null : quantity(liquidVolumesMl.reduce((sum, value) => sum + quantity(value, '液体投料体积', true), 0), '液体投料体积之和', true);
  const tooSmall = liquidMl !== null && volumeMl < liquidMl && (liquidMl - volumeMl) / liquidMl > 8 * Number.EPSILON;
  return { molar, volumeMl, liquidMl, supplementMl: liquidMl === null || tooSmall ? null : Math.max(0, volumeMl - liquidMl), tooSmall };
}
