import { inspectCas } from '../chemistry/validation';
import type { Compound } from '../chemistry/types';
import { comparisonText } from '../import/candidates';
import type { InventoryItem } from '../inventory/types';
import type { InventoryRepository } from '../storage/inventory-repository';
import type { InventorySnapshot } from '../import/preview-types';

export interface LocatorRow {
  readonly id: string;
  readonly name: string;
  readonly cas: string;
}

export type MatchBasis = 'cas' | 'name' | 'alias' | 'fuzzy';

interface Bottle {
  readonly item: InventoryItem;
  readonly compound: Compound | undefined;
  readonly cas: string;
  readonly location: string | null;
}

export interface InventoryCandidate extends Bottle {
  readonly basis: MatchBasis;
}

interface CandidateSet {
  readonly candidates: readonly InventoryCandidate[];
  readonly conflicts: number;
  readonly fuzzyLimited: boolean;
}

export interface LocatedRow extends CandidateSet {
  readonly row: LocatorRow;
}

export interface ReactionLocations {
  readonly revision: number;
  readonly inventoryCount: number;
  readonly rows: readonly LocatedRow[];
}

type ReadInventory = Pick<InventoryRepository, 'getInventoryRevision' | 'getSnapshot' | 'getOriginsByEntity' | 'getImportBatch'>;
type Posting<T> = Map<string, T[]>;
const MAX_FUZZY_NAMES = 1500;
const MAX_FUZZY_BOTTLES = 1000;
const rank: Record<MatchBasis, number> = { cas: 0, name: 1, alias: 2, fuzzy: 3 };
const nameKey = (text: string | null | undefined) => comparisonText(text).replace(/\s+/g, ' ');
const casKey = (text: string | null | undefined) => comparisonText(text).replace(/[\u2010-\u2015\u2212]/g, '-').replace(/\s/g, '');
const collator = new Intl.Collator('zh-CN', { numeric: true });
const yieldToUI = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function add<T>(index: Posting<T>, key: string, entry: T): void {
  if (!key) return;
  const values = index.get(key);
  if (values) values.push(entry);
  else index.set(key, [entry]);
}

function bigrams(name: string): Set<string> {
  const grams = new Set<string>();
  for (let offset = 0; offset + 1 < name.length; offset++) grams.add(name.slice(offset, offset + 2));
  return grams;
}

export function recordedLocation(item: InventoryItem): string | null {
  const location = item.location;
  if (!location) return null;
  const parts = [location.rawText, location.room, location.storage].map(part => part?.trim()).filter(Boolean);
  return [...new Set(parts)].join(' · ') || null;
}

export function unconfirmedLocationSuggestions(item: InventoryItem): readonly string[] {
  if (recordedLocation(item) !== null) return [];
  const sheets = item.dataSources.map(source => source.importOrigin?.sheetName?.trim()).filter((name): name is string => !!name);
  return [...new Set(sheets)];
}

async function buildIndex(snapshot: InventorySnapshot, signal: AbortSignal) {
  const byCas: Posting<Bottle> = new Map();
  const byName: Posting<Bottle> = new Map();
  const byAlias: Posting<Bottle> = new Map();
  const namesByGram: Posting<string> = new Map();
  const compounds = new Map(snapshot.compounds.map(compound => [compound.compoundId, compound]));
  let inventoryCount = 0;
  for (const [index, item] of snapshot.items.entries()) {
    if (index > 0 && index % 1000 === 0) {
      await yieldToUI();
      signal.throwIfAborted();
    }
    if (item.archived) continue;
    inventoryCount++;
    const compound = item.compoundId ? compounds.get(item.compoundId) : undefined;
    const entry: Bottle = { item, compound, cas: casKey(compound?.cas), location: recordedLocation(item) };
    add(byCas, entry.cas, entry);
    const names = new Set([compound?.preferredName, compound?.nameZh, compound?.nameEn, item.originalImportName].map(nameKey).filter(Boolean));
    for (const key of names) add(byName, key, entry);
    const aliases = new Set([...(compound?.aliases ?? []), compound?.abbreviation].map(nameKey).filter(key => key && !names.has(key)));
    for (const key of aliases) add(byAlias, key, entry);
  }
  const uniqueNames = new Set([...byName.keys(), ...byAlias.keys()]);
  let indexed = 0;
  for (const name of uniqueNames) {
    if (++indexed % 1000 === 0) {
      await yieldToUI();
      signal.throwIfAborted();
    }
    for (const gram of bigrams(name)) add(namesByGram, gram, name);
  }
  return { revision: snapshot.inventoryRevision, inventoryCount, byCas, byName, byAlias, namesByGram };
}

type LocatorIndex = Awaited<ReturnType<typeof buildIndex>>;

function locate(index: LocatorIndex, name: string, cas: string): CandidateSet {
  const selected = new Map<string, InventoryCandidate>();
  const conflicts = new Set<string>();
  function collect(entries: readonly Bottle[] | undefined, basis: MatchBasis): void {
    for (const entry of entries ?? []) {
      const id = entry.item.inventoryItemId;
      if (cas && entry.cas && entry.cas !== cas) conflicts.add(id);
      else if (!selected.has(id)) selected.set(id, { ...entry, basis });
    }
  }

  if (cas && inspectCas(cas) === 'valid') collect(index.byCas.get(cas), 'cas');
  collect(index.byName.get(name), 'name');
  collect(index.byAlias.get(name), 'alias');
  let fuzzyLimited = false;
  if (selected.size === 0 && name.length >= 2) {
    let names: readonly string[] | undefined;
    for (const gram of bigrams(name)) {
      const bucket = index.namesByGram.get(gram) ?? [];
      if (!names || bucket.length < names.length) names = bucket;
      if (!bucket.length) break;
    }
    fuzzyLimited = (names?.length ?? 0) > MAX_FUZZY_NAMES;
    let probes = 0;
    for (const key of names?.slice(0, MAX_FUZZY_NAMES) ?? []) {
      if (!key.includes(name)) continue;
      for (const entries of [index.byName.get(key) ?? [], index.byAlias.get(key) ?? []]) {
        const remaining = MAX_FUZZY_BOTTLES - probes;
        collect(entries.slice(0, remaining), 'fuzzy');
        if (entries.length > remaining) fuzzyLimited = true;
        probes += Math.min(entries.length, remaining);
      }
    }
  }
  const candidates = [...selected.values()].sort((left, right) => rank[left.basis] - rank[right.basis]
    || Number(!left.location) - Number(!right.location)
    || collator.compare(left.location ?? '', right.location ?? '')
    || collator.compare(left.item.bottleNumber ?? '', right.item.bottleNumber ?? '')
    || (left.item.inventoryItemId < right.item.inventoryItemId ? -1 : 1));
  return { candidates, conflicts: conflicts.size, fuzzyLimited };
}

export function createReactionLocator(inventory: ReadInventory) {
  let cache: LocatorIndex | undefined;
  let generation = 0;

  return {
    invalidate: () => { generation++; cache = undefined; },
    async find(rows: readonly LocatorRow[], signal: AbortSignal): Promise<ReactionLocations> {
      const revision = await inventory.getInventoryRevision();
      signal.throwIfAborted();
      let index = cache;
      if (!index || index.revision !== revision) {
        const started = generation;
        const snapshot = await inventory.getSnapshot();
        signal.throwIfAborted();
        const built = await buildIndex(snapshot, signal);
        signal.throwIfAborted();
        index = built;
        // 旧构建可以返回给其调用者核验，但不能覆盖失效后或更高修订的缓存。
        if (started === generation && (!cache || cache.revision <= built.revision)) cache = built;
      }
      const memo = new Map<string, CandidateSet>();
      const results: LocatedRow[] = [];
      for (const [i, row] of rows.entries()) {
        if (i > 0 && i % 25 === 0) {
          await yieldToUI();
          signal.throwIfAborted();
        }
        const name = nameKey(row.name), cas = casKey(row.cas);
        const key = JSON.stringify([name, cas]);
        const match = memo.get(key) ?? locate(index, name, cas);
        memo.set(key, match);
        results.push({ row, ...match });
      }
      signal.throwIfAborted();
      return { revision: index.revision, inventoryCount: index.inventoryCount, rows: results };
    },
    async readSources(candidate: InventoryCandidate, revision: number) {
      const [itemOrigins, compoundOrigins] = await Promise.all([
        inventory.getOriginsByEntity('inventory-item', candidate.item.inventoryItemId),
        candidate.compound ? inventory.getOriginsByEntity('compound', candidate.compound.compoundId) : [],
      ]);
      const origins = [...itemOrigins, ...compoundOrigins];
      const batches = new Map(await Promise.all([...new Set(origins.map(origin => origin.batchId))]
        .map(async id => [id, await inventory.getImportBatch(id)] as const)));
      if (await inventory.getInventoryRevision() !== revision) return null;
      return origins.map(origin => ({ origin, fileName: batches.get(origin.batchId)?.fileName ?? null }));
    },
    getInventoryRevision: inventory.getInventoryRevision,
  };
}
