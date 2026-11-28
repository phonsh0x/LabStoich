import { inspectCas } from '../chemistry/validation';
import { regulationLabels, type CatalogRecord, type RegulationRecord } from './types';

const weights: Record<string, number> = {
  H: 1.008, Li: 6.94, B: 10.81, C: 12.011, N: 14.007, O: 15.999, F: 18.9984, Na: 22.98977, Mg: 24.305,
  Al: 26.98154, Si: 28.085, P: 30.97376, S: 32.06, Cl: 35.45, K: 39.0983, Ca: 40.078, Ti: 47.867,
  Cr: 51.9961, Mn: 54.938, Fe: 55.845, Co: 58.933, Ni: 58.6934, Cu: 63.546, Zn: 65.38, Se: 78.971,
  Br: 79.904, Pd: 106.42, Ag: 107.8682, Sn: 118.710, I: 126.90447, Cs: 132.90545, Pt: 195.084, Au: 196.96657,
};

/** 平均原子量的粗略一致性筛查，绝不用于生成正式摩尔质量。 */
export function formulaMass(formula: string): number | null {
  if (formula.length > 256) return null;
  let total = 0;
  for (const part of formula.normalize('NFKC').split(/[·.]/u)) {
    const fragment = /^(\d+)?((?:[A-Z][a-z]?\d*)+)$/u.exec(part);
    if (!fragment) return null;
    const factor = Number(fragment[1] ?? 1);
    if (factor < 1 || factor > 9999) return null;
    for (const [, element, count] of fragment[2]!.matchAll(/([A-Z][a-z]?)(\d*)/gu)) {
      const weight = weights[element!], copies = count ? Number(count) : 1;
      if (weight === undefined || copies < 1 || copies > 9999) return null;
      total += weight * copies * factor;
    }
  }
  return total || null;
}

const object = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object'
  && Object.getPrototypeOf(value) === Object.prototype;
const label = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= 1024;
const optional = (value: unknown) => value === null || label(value);
const list = (value: unknown, limit = 64): value is string[] =>
  Array.isArray(value) && value.length <= limit && value.every(label) && new Set(value).size === value.length;
const date = (value: unknown) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;
function https(value: unknown): boolean {
  if (!label(value)) return false;
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password; }
  catch { return false; }
}

export function validateCatalog(records: readonly unknown[], regulations: readonly unknown[]) {
  const errors: string[] = [], ids = new Set<string>(), structures = new Set<string>(), casIds = new Set<string>(), cids = new Set<number>();
  for (const [index, row] of records.entries()) {
    const key = object(row) && label(row.id) ? row.id : String(index + 1);
    const issue = (message: string) => errors.push(key + '：' + message);
    if (!object(row) || !label(row.id) || !/^[a-z][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/.test(row.id)
      || !label(row.nameZh) || !/[\p{Script=Han}]/u.test(row.nameZh) || !label(row.nameEn) || !/[A-Za-z]/.test(row.nameEn)
      || !positive(row.mw) || !optional(row.formula) || !optional(row.smiles) || !optional(row.inchiKey)
      || !optional(row.abbreviation) || !list(row.aliases) || !list(row.categories) || !row.categories.length || !list(row.uses)
      || ![null, 'liquid', 'solid', 'gas'].includes(row.physicalState as string | null)) {
      issue('身份核心字段无效'); continue;
    }
    if (ids.has(row.id)) issue('ID 重复');
    ids.add(row.id);
    if (row.cas !== null) {
      if (typeof row.cas !== 'string' || inspectCas(row.cas) !== 'valid') issue('CAS 格式或校验位无效');
      else if (casIds.has(row.cas)) issue('CAS 重复或需要人工拆分');
      else casIds.add(row.cas);
    }
    if (row.inchiKey !== null && typeof row.inchiKey === 'string') {
      if (!/^[A-Z]{14}-[A-Z]{10}-[A-Z]$/.test(row.inchiKey) || structures.has(row.inchiKey)) issue('InChIKey 无效或重复');
      structures.add(row.inchiKey);
    }
    if (row.pubChemCid !== null) {
      if (!positive(row.pubChemCid) || !Number.isSafeInteger(row.pubChemCid) || cids.has(row.pubChemCid)
        || (row.id.startsWith('pubchem:') && row.id !== 'pubchem:' + row.pubChemCid)) issue('CID 无效、重复或与 ID 不一致');
      else cids.add(row.pubChemCid);
    }
    if (typeof row.formula === 'string') {
      const expected = formulaMass(row.formula);
      if (expected === null || Math.abs(row.mw - expected) > Math.max(.12, expected * .001)) issue('分子式与平均摩尔质量需复核');
    }
    const form = row.form;
    if (!object(form) || !['pure', 'solution'].includes(String(form.kind))
      || ![form.salt, form.hydrate, form.solvate, form.stereochemistry].every(optional)
      || (form.kind === 'pure' ? form.concentration !== null : !object(form.concentration)
        || !positive(form.concentration.value) || !['mass-percent', 'volume-percent', 'mol/L'].includes(String(form.concentration.unit))
        || (form.concentration.unit !== 'mol/L' && form.concentration.value > 100))) issue('物质形态或浓度无效');
    else if (form.hydrate && typeof row.formula === 'string' && !row.formula.includes('H')) issue('水合标签与分子式明显冲突');
    const density = row.density;
    if (density !== null && (!object(density) || !positive(density.value) || density.unit !== 'g/mL'
      || typeof density.temperatureC !== 'number' || !Number.isFinite(density.temperatureC) || !label(density.condition))) issue('密度必须绑定单位、温度及适用条件');
    const sources = row.sources;
    if (!Array.isArray(sources) || sources.length > 24 || !sources.every(source => object(source) && list(source.fields)
      && label(source.provider) && label(source.record) && https(source.url) && label(source.licence) && date(source.verifiedOn))) {
      issue('字段来源或许可信息无效');
    } else {
      const coverage = new Set(sources.flatMap(source => source.fields as string[]));
      for (const field of ['nameZh', 'nameEn', 'mw', 'cas', 'formula', 'smiles', 'inchiKey', 'pubChemCid',
        'abbreviation', 'aliases', 'categories', 'uses', 'form', 'physicalState', 'density']) {
        const value = row[field];
        if (value !== null && (!Array.isArray(value) || value.length) && !coverage.has(field)) issue('缺少字段来源 ' + field);
      }
    }
  }
  const seen = new Set<string>();
  for (const row of regulations) {
    if (!object(row) || !label(row.compoundId) || !ids.has(row.compoundId) || !label(row.kind) || !Object.hasOwn(regulationLabels, row.kind)
      || row.region !== 'CN' || !label(row.authority) || !label(row.edition) || !label(row.condition) || !date(row.verifiedOn)
      || !https(row.source) || !https(row.evidence) || (row.kind === 'ghs' && !label(row.classification))) {
      errors.push('法规分类记录无效'); continue;
    }
    const key = JSON.stringify([row.compoundId, row.kind, row.edition, row.condition, row.classification]);
    if (seen.has(key)) errors.push('法规分类记录重复 ' + row.compoundId);
    seen.add(key);
  }
  return { errors, records: records as readonly CatalogRecord[], regulations: regulations as readonly RegulationRecord[] };
}
