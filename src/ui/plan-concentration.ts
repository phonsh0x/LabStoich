import { reactionConcentration } from '../calculator/reaction-concentration';
import { volumeFromMass } from '../calculator/density';
import { quantity, ratio } from '../calculator/quantities';
import type { ReactionConcentrationPlan, ReactionPlan } from '../history/reaction-plan';
import { calculateWorkbench, densityFor } from './calculation';
import type { ReagentRow } from './model';

export function plannedReactionConcentration(rows: readonly ReagentRow[], baseline: string | null, plan: ReactionPlan | null | undefined,
  target: ReactionConcentrationPlan, manualMmol?: number) {
  const results = calculateWorkbench(rows, baseline, undefined, plan);
  const reactionMmol = quantity(manualMmol ?? results.get(target.referenceRowId)?.mmol, '参考行计划有效量（mmol）');
  const liquidEntries = (target.liquidRowIds ?? []).map(id => {
    const row = rows.find(r => r.id === id);
    const result = results.get(id);
    let volume = result?.volumeUL ?? null;
    if (volume === null && row && !row.solution && result?.massMg != null) {
      const converted = volumeFromMass({ unit: 'mg', value: result.massMg }, densityFor(row).value, 'uL');
      if (converted.status === 'success') volume = converted.volume.value;
    }
    return { name: row?.name || id, kind: row?.solution ? 'solution' as const : 'reagent' as const,
      ml: volume === null ? null : ratio([volume], [1000]) };
  });
  const missing = liquidEntries.filter(row => row.ml === null).map(row => row.name);
  const volumes = target.liquidRowIds === null || missing.length ? null : liquidEntries.map(entry => entry.ml!);
  return { ...reactionConcentration(reactionMmol, target, volumes), reactionMmol, missing, liquidEntries };
}
