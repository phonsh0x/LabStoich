import type { Compound } from '../chemistry/types';
import type { InventoryItem } from '../inventory/types';
import { comparisonText } from './candidates';
import type { CompoundIdentity, CompoundMatch, DuplicateMatch } from './preview-types';

const maxMatches = 20;
const names = (identity: CompoundIdentity) => [...new Set([
  identity.preferredName, identity.nameZh, identity.nameEn, ...identity.aliases,
].map(comparisonText).filter(Boolean))];

function add<T>(index: Map<string, T[]>, key: string, value: T) {
  if (!key) return;
  let values = index.get(key);
  if (!values) { values = []; index.set(key, values); }
  if (values.length <= maxMatches + 1) values.push(value);
}

export function compoundIndex(compounds: readonly Compound[]) {
  const byId = new Map(compounds.map(compound => [compound.compoundId, compound]));
  const byName = new Map<string, Compound[]>();
  const byCas = new Map<string, Compound[]>();
  const byMass: { readonly value: number; readonly compound: Compound }[] = [];
  for (const compound of compounds) {
    for (const name of names(compound)) add(byName, name, compound);
    if (compound.cas) add(byCas, compound.cas, compound);
    if (compound.averageMolarMass?.value != null) byMass.push({ value: compound.averageMolarMass.value, compound });
  }
  byMass.sort((left, right) => left.value - right.value);
  function find(identity: CompoundIdentity | null) {
    const matches = new Map<string, CompoundMatch>();
    let truncated = false;
    const record = (compound: Compound, reason: CompoundMatch['reasons'][number]) => {
      if (!identity) return;
      const previous = matches.get(compound.compoundId);
      if (previous) {
        if (!previous.reasons.includes(reason)) matches.set(compound.compoundId, { ...previous, reasons: [...previous.reasons, reason] });
      } else if (matches.size < maxMatches) {
        const conflicts: CompoundMatch['conflicts'][number][] = [];
        if (identity.cas && compound.cas && identity.cas !== compound.cas) conflicts.push('cas');
        for (const [field, label] of [['saltForm', 'salt-form'], ['hydrationState', 'hydration']] as const) {
          const incoming = comparisonText(identity.chemicalForm[field]);
          const existing = comparisonText(compound.chemicalForm[field]);
          // 有明确形态的一方不可被另一方的未知形态隐式覆盖。
          if (incoming !== existing) conflicts.push(label);
        }
        if (identity.averageMolarMass?.value != null && compound.averageMolarMass?.value != null
          && Math.abs(identity.averageMolarMass.value - compound.averageMolarMass.value) > 3) conflicts.push('molar-mass');
        matches.set(compound.compoundId, { compoundId: compound.compoundId, reasons: [reason], conflicts });
      } else {
        truncated = true;
      }
    };
    if (!identity) return { matches: [], truncated };
    if (identity.cas) for (const compound of byCas.get(identity.cas) ?? []) record(compound, 'cas');
    for (const name of names(identity)) for (const compound of byName.get(name) ?? []) record(compound, 'name');
    const value = identity.averageMolarMass?.value;
    if (value != null) {
      let start = 0, end = byMass.length;
      while (start < end) {
        const mid = Math.floor((start + end) / 2);
        if (byMass[mid]!.value < value - 3) start = mid + 1;
        else end = mid;
      }
      const limit = start + maxMatches + 1;
      for (let i = start; i < byMass.length && byMass[i]!.value <= value + 3; i++) {
        if (i === limit) { truncated = true; break; }
        record(byMass[i]!.compound, 'near-mw');
      }
    }
    return { matches: [...matches.values()], truncated };
  }
  return { byId, find };
}

export function duplicateKey(item: InventoryItem, identity: CompoundIdentity | null, sheetId?: string) {
  const scope = item.laboratoryId !== null ? ['lab', item.laboratoryId] : sheetId ? ['sheet', sheetId] : null;
  if (!scope) return null;
  const bottle = comparisonText(item.bottleNumber);
  if (bottle) return { key: JSON.stringify([...scope, 'bottle', bottle]), reason: 'bottle-label' } as const;
  const location = [item.location?.rawText, item.location?.room, item.location?.storage].map(comparisonText);
  const batch = comparisonText(item.batchNumber);
  const provider = comparisonText(item.brand || item.supplier);
  const spec = comparisonText(item.specification);
  const name = comparisonText(item.originalImportName || identity?.preferredName);
  if (!name || !batch || !location.some(Boolean) || (!provider && !spec)) return null;
  return { key: JSON.stringify([...scope, 'details', name, identity?.cas ?? null,
    comparisonText(identity?.chemicalForm.saltForm), comparisonText(identity?.chemicalForm.hydrationState),
    ...location, batch, provider, spec]), reason: 'record-evidence' } as const;
}

export function duplicateIndex() {
  const entries = new Map<string, DuplicateMatch[]>();
  return {
    add(key: string, value: DuplicateMatch) { add(entries, key, value); },
    find(key: string | null, rowKey: string, extraKey: string | null) {
      const primary = key === null ? [] : entries.get(key) ?? [];
      const extra = extraKey === null ? [] : entries.get(extraKey) ?? [];
      const matches = [...primary, ...extra].filter(match => match.kind !== 'batch' || match.rowKey !== rowKey);
      return { matches: matches.slice(0, maxMatches), truncated: matches.length > maxMatches };
    },
  };
}

export function unscopedBottleKey(item: InventoryItem): string | null {
  const label = comparisonText(item.bottleNumber);
  return label ? JSON.stringify(['unscoped-bottle', label]) : null;
}
