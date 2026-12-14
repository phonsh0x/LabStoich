import { quantity } from '../calculator/quantities';
import type { YieldReactantSnapshot, YieldSetup } from '../history/yield-record';
import type { ReactionRecord } from '../history/workspace';
import { calculateWorkbench, effectiveActual } from './calculation';

export function buildReactantSnapshot(
  record: ReactionRecord,
  row: ReactionRecord['draft']['reagents'][number],
  basis: 'actual' | 'plan',
  coefficient: number,
  planned: ReturnType<typeof calculateWorkbench> | null,
  legacyDescription = false,
): YieldReactantSnapshot {
  const { draft } = record;
  const actual = basis === 'actual' ? effectiveActual(row) : null;
  const fixed = draft.plan?.fixed.find(item => item.rowId === row.id)?.amount;
  if (basis === 'plan' && !fixed && !draft.plan?.baseline) throw new Error(`${row.name || row.id}：请先保存明确的计划规模或固定用量`);
  const amount = planned ? planned.get(row.id)?.mmol : actual?.value;
  if (amount == null) throw new Error(`${row.name || row.id}：${actual?.issue ?? '计划有效投料缺失'}`);
  const dose: YieldReactantSnapshot['dose'] = basis === 'plan' ? (fixed ?? (row.id === draft.baselineReagentId ? draft.plan?.baseline : null))
    ? { ...(fixed ?? draft.plan!.baseline!), massPurityPercent: null } : { value: amount, unit: 'mmol', massPurityPercent: null }
    : { value: (row.mode === 'mass' ? row.actualMassMg : row.actualVolumeUL)!, unit: row.mode === 'mass' ? 'mg' : 'uL',
      massPurityPercent: !row.solution && row.purityKind === 'mass-percent' ? row.purity : null };
  const description = basis === 'plan' ? (fixed ? `固定 ${fixed.value} ${fixed.unit}` : '已保存计划规模与投料当量')
    : `${row.mode === 'mass' ? row.actualMassMg + ' mg' : row.actualVolumeUL + ' μL'} · ${row.solution ? row.solution.source
      : row.purityKind === 'mass-percent' && row.purity !== null ? '质量纯度 ' + row.purity + '%' : '有效量按 100% 质量纯度计算假设'}`;
  // 保留旧快照的可读描述。新记录补全基准与口径，仍使用原有备份字段。
  const indicator = {
    'mass-percent': '质量百分比', 'assay-percent': '含量', 'hplc-area-percent': 'HPLC 面积', unknown: '指标未确认',
  }[row.purityKind];
  const context = [
    '基准行 ' + (draft.baselineReagentId ?? '无'),
    row.mode === 'mass' ? '质量' : '体积',
    ...(!row.solution && (basis === 'plan' || row.purityKind !== 'mass-percent')
      ? [indicator + ' ' + (row.purity === null ? '未填' : row.purity + '%')] : []),
    description,
  ];
  const calculationBasis = legacyDescription ? description : context.join(' · ').slice(0, 1024);
  return {
    rowId: row.id, name: row.name, formula: row.formulaSnapshot?.formula ?? '', identity: row.compoundReference?.id ?? '',
    mw: row.mw, effectiveMmol: quantity(amount, '有效投料 mmol'), coefficient, calculationBasis, dose, solution: row.solution ?? null,
  };
}

function sameInputs(a: YieldReactantSnapshot, b: YieldReactantSnapshot): boolean {
  return a.name === b.name && a.identity === b.identity && a.mw === b.mw
    && (!b.formula || a.formula === b.formula)
    && a.dose?.value === b.dose?.value && a.dose?.unit === b.dose?.unit
    && a.dose?.massPurityPercent === b.dose?.massPurityPercent
    && a.solution?.unit === b.solution?.unit && a.solution?.concentration === b.solution?.concentration
    && a.solution?.density === b.solution?.density && a.solution?.source === b.solution?.source;
}

/** 手动计算器的计量独立于台账。其他快照必须与同一行的当前投料一致。 */
export function yieldBasisIssue(record: ReactionRecord, setup: YieldSetup): string | null {
  if (setup.basis === 'manual') return null;
  const { draft } = record;
  const planned = setup.basis === 'plan'
    ? calculateWorkbench(draft.reagents, draft.baselineReagentId, undefined, draft.plan) : null;
  for (const saved of setup.reactants) {
    const row = draft.reagents.find(item => item.id === saved.rowId);
    const label = saved.name || saved.rowId;
    if (!row) return label + ' 已移除，请重新确认计量系数。';
    if (saved.effectiveMmol === null || !saved.dose) return label + ' 的用量尚未确认，请重新确认计量系数。';
    try {
      const current = buildReactantSnapshot(record, row, setup.basis, saved.coefficient, planned);
      if (current.effectiveMmol !== saved.effectiveMmol) {
        return label + ' 的有效量已从 ' + saved.effectiveMmol + ' mmol 变为 ' + current.effectiveMmol + ' mmol，请重新确认计量系数。';
      }
      if (!sameInputs(saved, current) || (saved.calculationBasis !== current.calculationBasis
        && saved.calculationBasis !== buildReactantSnapshot(record, row, setup.basis, saved.coefficient, planned, true).calculationBasis)) {
        return label + ' 的投料依据已变化，请重新确认计量系数。';
      }
    } catch {
      return label + ' 当前用量无效，请核对投料并重新确认计量系数。';
    }
  }
  return null;
}
