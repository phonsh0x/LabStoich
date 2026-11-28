import type { CatalogEntry, RegulationRecord } from './types';

const normalized = (text: string | null | undefined) => (text ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
const formulaKey = (text: string | null | undefined) => (text ?? '').normalize('NFKC').replace(/\s+/g, '');
const casKey = (text: string | null | undefined) => normalized(text).replace(/[‐‑‒–—−]/g, '-');

function distance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let before = new Uint8Array(b.length + 1), current = new Uint8Array(b.length + 1);
  before.fill(max + 1);
  for (let j = 0; j <= Math.min(b.length, max); j++) before[j] = j;
  for (let i = 1; i <= a.length; i++) {
    current.fill(max + 1);
    if (i <= max) current[0] = i;
    let lower = current[0]!;
    for (let j = Math.max(1, i - max); j <= Math.min(b.length, i + max); j++) {
      const cost = Math.min(before[j]! + 1, current[j - 1]! + 1, before[j - 1]! + Number(a[i - 1] !== b[j - 1]));
      current[j] = cost;
      lower = Math.min(lower, cost);
    }
    if (lower > max) return max + 1;
    [before, current] = [current, before];
  }
  return before[b.length]!;
}

export interface SearchOptions {
  readonly tolerance?: number;
  readonly category?: string;
  readonly regulation?: RegulationRecord['kind'] | 'unverified';
  readonly limit?: number;
}
export interface CatalogMatch {
  readonly entry: CatalogEntry;
  readonly reason: 'CAS' | '身份 ID' | '分子式' | '名称或别名' | '前缀' | '包含' | '拼写近似' | '摩尔质量近似' | '浏览';
  readonly difference?: number;
}

export function createCatalogSearch(entries: readonly CatalogEntry[]) {
  const rows = entries.map(entry => {
    const { compound } = entry;
    const names = [...new Set([compound.preferredName, compound.nameZh, compound.nameEn, compound.abbreviation, ...compound.aliases].map(normalized))].filter(Boolean);
    const tokens = [...new Set(names.flatMap(name => name.match(/[a-z][a-z0-9]{3,39}/g) ?? []))];
    return { entry, names, tokens, cas: casKey(compound.cas), formula: formulaKey(compound.molecularFormula), mw: compound.averageMolarMass?.value };
  });
  const byMass = rows.filter(row => row.mw != null).sort((a, b) => a.mw! - b.mw!);
  return (query: string, options: SearchOptions = {}): readonly CatalogMatch[] => {
    const term = casKey(query).slice(0, 120);
    const filter = (entry: CatalogEntry) => (!options.category || entry.categories.includes(options.category))
      && (!options.regulation || (options.regulation === 'unverified' ? !entry.regulations.length
        : entry.regulations.some(record => record.kind === options.regulation)));
    const limit = Math.max(1, Math.min(options.limit ?? 50, 100));
    if (/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(term)) {
      const mass = Number(term), tolerance = options.tolerance ?? 1;
      if (!Number.isFinite(mass) || mass <= 0 || !Number.isFinite(tolerance) || tolerance < .001 || tolerance > 50) return [];
      const low = mass - tolerance - 1e-9, high = mass + tolerance + 1e-9;
      let i = 0, end = byMass.length;
      while (i < end) {
        const mid = Math.floor((i + end) / 2);
        if (byMass[mid]!.mw! < low) i = mid + 1; else end = mid;
      }
      const matches: CatalogMatch[] = [];
      for (; i < byMass.length && byMass[i]!.mw! <= high; i++) {
        const row = byMass[i]!;
        if (filter(row.entry)) matches.push({ entry: row.entry, reason: '摩尔质量近似', difference: row.mw! - mass });
      }
      return matches.sort((a, b) => Math.abs(a.difference!) - Math.abs(b.difference!) || a.entry.compound.compoundId.localeCompare(b.entry.compound.compoundId)).slice(0, limit);
    }
    const matches: { match: CatalogMatch; rank: number }[] = [];
    const fmt = formulaKey(query);
    const allowFuzzy = /^[a-z][a-z0-9]{3,39}$/.test(term);
    for (const { entry, names, tokens, cas, formula } of rows) {
      if (!filter(entry)) continue;
      let reason: CatalogMatch['reason'], rank: number;
      if (!term) { reason = '浏览'; rank = 5; }
      else if (cas && term === cas) { reason = 'CAS'; rank = 0; }
      else if (term === entry.compound.compoundId) { reason = '身份 ID'; rank = 0; }
      else if (formula && fmt === formula) { reason = '分子式'; rank = 1; }
      else if (names.includes(term)) { reason = '名称或别名'; rank = 2; }
      else if (names.some(name => name.startsWith(term))) { reason = '前缀'; rank = 3; }
      else if (term.length >= 2 && names.some(name => name.includes(term))) { reason = '包含'; rank = 4; }
      else if (allowFuzzy) {
        const max = term.length <= 5 ? 1 : 2;
        let closest = max + 1;
        for (const token of tokens) closest = Math.min(closest, distance(term, token, max));
        if (closest > max) continue;
        reason = '拼写近似'; rank = 5 + closest;
      } else continue;
      matches.push({ match: { entry, reason }, rank });
    }
    return matches.sort((a, b) => a.rank - b.rank || a.match.entry.compound.compoundId.localeCompare(b.match.entry.compound.compoundId))
      .slice(0, limit).map(row => row.match);
  };
}
