import type { Compound, CompoundDataField } from '../chemistry/types';
import { validateCompound } from '../chemistry/validation';
import type { CatalogEntry } from './types';
import { formulaMass } from './validation';

interface CustomFields {
  readonly nameZh: string;
  readonly nameEn: string;
  readonly abbreviation: string;
  readonly aliases: readonly string[];
  readonly categories: readonly string[];
  readonly cas: string;
  readonly formula: string;
  readonly mw: string;
  readonly salt: string;
  readonly hydrate: string;
  readonly reference: string;
}

const customId = /^custom:[a-f0-9-]{36}$/i;
export const isCustomCompound = (entry: Compound) => customId.test(entry.compoundId) && entry.catalogCategories !== undefined;
const nullable = (value: string) => value.trim() || null;
const asList = (values: readonly string[]) => [...new Set(values.map(value => value.trim()).filter(Boolean))];

function checked(record: unknown): Compound {
  const result = validateCompound(record);
  if (result.status === 'error') throw new Error('化合物字段无效：' + result.errors[0].path);
  const value = result.compound;
  if (!isCustomCompound(value) || !value.dataSources.some(source => source.kind === 'user-input')) throw new Error('不是有效的自定义化合物');
  const mw = value.averageMolarMass?.value;
  if (value.molecularFormula && mw != null) {
    const estimated = formulaMass(value.molecularFormula);
    if (estimated !== null && Math.abs(estimated - mw) > Math.max(.12, estimated * .001)) {
      throw new Error('平均摩尔质量与分子式不一致，请核对数值、盐型和水合状态。');
    }
  }
  return value;
}

export function createCustomCompound(fields: CustomFields, previous?: Compound): Compound {
  const nameZh = nullable(fields.nameZh), nameEn = nullable(fields.nameEn);
  if (!(nameZh || nameEn) || !fields.reference.trim()) throw new Error('请填写名称及数据来源。');
  const mw = fields.mw.trim();
  if (mw && !/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(mw)) throw new Error('请填写有效的平均摩尔质量（g/mol）。');
  const dataFields: [CompoundDataField, ...CompoundDataField[]] = [
    'preferredName', 'nameZh', 'nameEn', 'aliases', 'abbreviation', 'cas', 'molecularFormula', 'averageMolarMass', 'chemicalForm', 'catalogCategories',
  ];
  return checked({
    ...previous, compoundId: previous?.compoundId ?? 'custom:' + crypto.randomUUID(), preferredName: nameZh ?? nameEn,
    nameZh, nameEn, abbreviation: nullable(fields.abbreviation), aliases: asList(fields.aliases), catalogCategories: asList(fields.categories),
    cas: nullable(fields.cas), molecularFormula: nullable(fields.formula),
    averageMolarMass: mw ? { kind: 'average', unit: 'g/mol', value: Number(mw) } : null,
    chemicalForm: { saltForm: nullable(fields.salt), hydrationState: nullable(fields.hydrate) },
    verificationStatus: 'user-input', dataSources: [{ sourceId: crypto.randomUUID(), kind: 'user-input',
      reference: fields.reference.trim(), fields: dataFields }, ...(previous?.dataSources ?? [])],
  });
}

const normalize = (name: string | null | undefined) => (name ?? '').normalize('NFKC').trim().toLowerCase();

export function compoundConflicts(entries: readonly Compound[], proposed: readonly Compound[]): string[] {
  const ids = new Map<string, Compound>(), cas = new Map<string, Compound>(), names = new Map<string, Compound>();
  const nameKeys = (entry: Compound) => [...new Set([entry.preferredName, entry.nameZh, entry.nameEn].map(normalize))]
    .filter(Boolean).map(name => JSON.stringify([name, normalize(entry.chemicalForm.saltForm), normalize(entry.chemicalForm.hydrationState)]));
  const add = (entry: Compound) => {
    ids.set(entry.compoundId, entry);
    if (entry.cas) cas.set(entry.cas, entry);
    for (const key of nameKeys(entry)) names.set(key, entry);
  };
  const replacing = new Set(proposed.map(entry => entry.compoundId));
  for (const entry of entries) if (!replacing.has(entry.compoundId)) add(entry);
  const problems: string[] = [];
  for (const entry of proposed) {
    const duplicate = ids.get(entry.compoundId) ?? (entry.cas ? cas.get(entry.cas) : undefined)
      ?? nameKeys(entry).map(key => names.get(key)).find(Boolean);
    if (duplicate) problems.push(entry.preferredName + ' 与 ' + duplicate.preferredName + ' 可能重复或冲突');
    add(entry);
  }
  return problems;
}

export function customLibraryJson(compounds: readonly Compound[]): string {
  return JSON.stringify({ format: 'LabStoich-CustomCompounds', version: 1, compounds: compounds.filter(isCustomCompound) }, null, 2) + '\n';
}

export function parseCustomLibrary(text: string): readonly Compound[] {
  if (text.length > 4 * 1024 * 1024 || new TextEncoder().encode(text).length > 4 * 1024 * 1024) throw new Error('自定义化合物文件超过 4 MiB');
  const value: unknown = JSON.parse(text);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('自定义化合物文件结构无效');
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== 3 || record.format !== 'LabStoich-CustomCompounds' || record.version !== 1
    || !Array.isArray(record.compounds) || !record.compounds.length || record.compounds.length > 10_000) throw new Error('自定义化合物文件格式或版本不受支持');
  return record.compounds.map(checked);
}

export const customEntry = (compound: Compound): CatalogEntry => ({
  compound, categories: compound.catalogCategories ?? [], regulations: [],
});
