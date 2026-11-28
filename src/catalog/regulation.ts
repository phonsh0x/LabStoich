import { regulationLabels, type RegulationRecord } from './types';

const modules = import.meta.glob('../../data/regulations/*.json', { eager: true, import: 'default' });
const tags = new Map<string, Set<string>>();
for (const values of Object.values(modules)) for (const row of values as readonly RegulationRecord[]) {
  const labels = tags.get(row.compoundId) ?? new Set<string>();
  labels.add(regulationLabels[row.kind]);
  tags.set(row.compoundId, labels);
}

export function regulationText(id: string | null | undefined): string {
  return [...(id ? tags.get(id) ?? [] : [])].join(' · ');
}
