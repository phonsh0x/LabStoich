import { densityFor } from './calculation';
import type { ReactionDraft } from '../storage/reaction-draft';

export function copyPlanDraft(source: ReactionDraft): ReactionDraft {
  const snapshot = structuredClone(source);
  const rows = snapshot.reagents.map(row => {
    const density = row.densitySelection.kind === 'inventory' ? densityFor(row).value : row.density;
    const rawInputs = { ...row.rawInputs };
    delete rawInputs.actualMassMg;
    delete rawInputs.actualVolumeUL;
    if (row.densitySelection.kind === 'inventory') delete rawInputs.density;
    return { ...row, density, densitySelection: { kind: 'manual' as const }, rawInputs,
      actualMassMg: null, actualVolumeUL: null, bottle: '', inventoryItemId: null, note: '' };
  });
  const initial = snapshot.reagents.find(row => row.id === snapshot.baselineReagentId);
  const legacyValue = initial?.mode === 'volume' ? initial.actualVolumeUL : initial?.actualMassMg;
  const legacy = legacyValue && legacyValue > 0
    ? { baseline: { value: legacyValue, unit: initial?.mode === 'volume' ? 'uL' as const : 'mg' as const }, fixed: [] } : undefined;
  const plan = snapshot.plan?.concentration && !snapshot.plan.baseline && legacy
    ? { ...snapshot.plan, baseline: legacy.baseline } : snapshot.plan ?? legacy;
  return { ...snapshot, schemaVersion: snapshot.schemaVersion === 4 ? 4 : plan ? 3 : snapshot.schemaVersion, reagents: rows, ...(plan ? { plan } : {}) };
}
