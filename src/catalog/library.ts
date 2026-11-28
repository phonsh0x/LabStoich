import type { Compound, CompoundDataField } from '../chemistry/types';
import { validateCompound } from '../chemistry/validation';
import { validateCatalog } from './validation';
import type { CatalogEntry, CatalogRecord } from './types';

const read = (parts: Record<string, unknown>): unknown[] => Object.entries(parts)
  .sort(([a], [b]) => a.localeCompare(b)).flatMap(([file, values]) => {
    if (!Array.isArray(values)) throw new Error('化合物数据文件应为数组：' + file);
    return values;
  });

export function toCompound(record: CatalogRecord): Compound {
  const sourceFields: Record<string, CompoundDataField[]> = {
    nameZh: ['nameZh', 'preferredName'], nameEn: ['nameEn'], aliases: ['aliases'],
    abbreviation: ['abbreviation'], cas: ['cas'], formula: ['molecularFormula'], mw: ['averageMolarMass'], form: ['chemicalForm'],
  };
  const dataSources: Compound['dataSources'][number][] = [];
  for (const [index, source] of record.sources.entries()) {
    const [first, ...fields] = [...new Set(source.fields.flatMap(field => sourceFields[field] ?? []))];
    if (first) dataSources.push({ sourceId: record.id + ':source:' + index, kind: 'external-reference',
      reference: source.provider + ' · ' + source.record + ' · ' + source.url, fields: [first, ...fields] });
  }
  const [first, ...rest] = dataSources;
  if (!first) throw new Error('缺少身份来源：' + record.id);
  const compound: Compound = {
    compoundId: record.id, preferredName: record.nameZh, nameZh: record.nameZh, nameEn: record.nameEn,
    aliases: record.aliases, abbreviation: record.abbreviation, cas: record.cas, molecularFormula: record.formula,
    averageMolarMass: { kind: 'average', unit: 'g/mol', value: record.mw },
    chemicalForm: { saltForm: record.form.salt, hydrationState: record.form.hydrate },
    verificationStatus: 'unverified', dataSources: [first, ...rest],
  };
  const checked = validateCompound(compound);
  if (checked.status === 'error') throw new Error(record.id + '：' + checked.errors[0].path);
  return checked.compound;
}

export function loadCatalog() {
  const manifests = import.meta.glob('../../data/manifest.json', { eager: true, import: 'default' });
  const manifest = manifests['../../data/manifest.json'] as {
    schemaVersion?: number; compatibleUpdateSchema?: number; catalogVersion?: string; regulationVersion?: string;
  };
  if (manifest?.schemaVersion !== 1 || manifest.compatibleUpdateSchema !== 1
    || !manifest.catalogVersion || !manifest.regulationVersion) throw new Error('内置数据版本不受支持');
  const records = read(import.meta.glob('../../data/compounds/*.json', { eager: true, import: 'default' }));
  const regulations = read(import.meta.glob('../../data/regulations/*.json', { eager: true, import: 'default' }));
  const result = validateCatalog(records, regulations);
  if (!records.length || result.errors.length) throw new Error(result.errors.join('\n') || '内置化合物库为空');
  const byCompound = new Map<string, typeof result.regulations[number][]>();
  for (const row of result.regulations) {
    const entries = byCompound.get(row.compoundId) ?? [];
    entries.push(row);
    byCompound.set(row.compoundId, entries);
  }
  const entries: CatalogEntry[] = result.records.map(record => ({
    record, compound: toCompound(record), categories: record.categories, regulations: byCompound.get(record.id) ?? [],
  }));
  return { manifest, entries };
}
