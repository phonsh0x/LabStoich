import type { Compound, CompoundDataField, CompoundValidationError, CompoundValidationErrorCode, CompoundValidationResult, DataSourceKind } from './types';

const fields: readonly CompoundDataField[] = ['preferredName', 'nameZh', 'nameEn', 'abbreviation', 'aliases', 'cas', 'molecularFormula', 'averageMolarMass', 'monoisotopicMass', 'chemicalForm', 'catalogCategories'];
const statuses = ['external-verified', 'formula-calculated', 'user-input', 'unverified', 'conflict'];
const sourceKinds = ['external-reference', 'user-input', 'formula-calculation'];
const text = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const own = (o: Record<string, unknown>, key: string): unknown => Object.hasOwn(o, key) ? o[key] : undefined;

export function inspectCas(cas: string): 'valid' | 'format' | 'checksum' {
  if (!/^[1-9][0-9]{1,6}-[0-9]{2}-[0-9]$/.test(cas)) return 'format';
  const digits = cas.replaceAll('-', '');
  const body = digits.slice(0, -1);
  let checksum = 0;
  for (let index = 0; index < body.length; index++) checksum += Number(body[index]) * (body.length - index);
  return checksum % 10 === Number(digits.at(-1)) ? 'valid' : 'checksum';
}

/** 单条规范实体校验，不解析编辑字符串、不核实来源真实性、不合并或修改数据。 */
export function validateCompound(input: unknown): CompoundValidationResult {
  const errors: CompoundValidationError[] = [];
  const id = typeof input === 'object' && input !== null && Object.hasOwn(input, 'compoundId')
    ? (input as Record<string, unknown>).compoundId : null;
  const compoundId = text(id) ? id : null;
  const add = (code: CompoundValidationErrorCode, path: string): void => { errors.push({ code, path, compoundId }); };
  function object(value: unknown, keys: readonly string[], path: string): Record<string, unknown> | null {
    if (value == null) { add('required', path); return null; }
    if (typeof value !== 'object' || Array.isArray(value)) { add('invalid-type', path); return null; }
    const o = value as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(o).sort()) if (!keys.includes(key)) add('unexpected-field', `${path}.${key}`);
    for (const key of keys) if (key in o && !Object.hasOwn(o, key)) add('required', `${path}.${key}`);
    return o;
  }
  function string(value: unknown, path: string, nullable = false): void {
    if (nullable && value === null) return;
    if (value == null) add('required', path);
    else if (typeof value !== 'string') add('invalid-type', path);
    else if (!text(value)) add('invalid-value', path);
  }
  function enumeration(value: unknown, values: readonly string[], path: string): void {
    if (value == null) add('required', path);
    else if (typeof value !== 'string') add('invalid-type', path);
    else if (!values.includes(value)) add('invalid-value', path);
  }
  function list(value: unknown, path: string, nonempty: boolean, item: (v: unknown, p: string) => void): void {
    if (value == null) { add('required', path); return; }
    if (!Array.isArray(value)) { add('invalid-type', path); return; }
    if (nonempty && value.length === 0) add('required', path);
    for (let i = 0; i < value.length; i++) item(Object.hasOwn(value, i) ? value[i] : undefined, `${path}[${i}]`);
  }
  function mass(value: unknown, path: string, kind: string, unit: string): void {
    if (value === null) return;
    const o = object(value, ['kind', 'value', 'unit'], path);
    if (!o) return;
    if (own(o, 'kind') !== kind) add(own(o, 'kind') == null ? 'required' : 'invalid-mass-kind', `${path}.kind`);
    const v = own(o, 'value');
    if (v !== null) {
      if (v === undefined) add('required', `${path}.value`);
      else if (typeof v !== 'number') add('invalid-type', `${path}.value`);
      else if (!Number.isFinite(v)) add('not-finite', `${path}.value`);
      else if (v <= 0) add('out-of-range', `${path}.value`);
    }
    if (own(o, 'unit') !== unit) add(own(o, 'unit') == null ? 'required' : 'invalid-unit', `${path}.unit`);
  }
  const o = object(input, ['compoundId', ...fields, 'verificationStatus', 'dataSources'], 'compound');
  if (o) {
    string(own(o, 'compoundId'), 'compound.compoundId');
    string(own(o, 'preferredName'), 'compound.preferredName');
    for (const key of ['nameZh', 'nameEn', 'abbreviation']) if (Object.hasOwn(o, key)) string(o[key], `compound.${key}`, true);
    list(own(o, 'aliases'), 'compound.aliases', false, (v, p) => string(v, p));
    if (Object.hasOwn(o, 'catalogCategories')) {
      list(o.catalogCategories, 'compound.catalogCategories', false, (v, p) => {
        string(v, p);
        if (typeof v === 'string' && v.length > 80) add('invalid-value', p);
      });
      if (Array.isArray(o.catalogCategories) && (o.catalogCategories.length > 32
        || new Set(o.catalogCategories).size !== o.catalogCategories.length)) add('invalid-value', 'compound.catalogCategories');
    }
    if (Object.hasOwn(o, 'cas')) {
      const cas = o.cas;
      string(cas, 'compound.cas', true);
      if (text(cas) && inspectCas(cas) !== 'valid') add('invalid-cas', 'compound.cas');
    }
    if (Object.hasOwn(o, 'molecularFormula')) string(o.molecularFormula, 'compound.molecularFormula', true);
    if (Object.hasOwn(o, 'averageMolarMass')) mass(o.averageMolarMass, 'compound.averageMolarMass', 'average', 'g/mol');
    if (Object.hasOwn(o, 'monoisotopicMass')) mass(o.monoisotopicMass, 'compound.monoisotopicMass', 'monoisotopic', 'Da');
    const form = object(own(o, 'chemicalForm'), ['saltForm', 'hydrationState'], 'compound.chemicalForm');
    if (form) for (const key of ['saltForm', 'hydrationState']) string(own(form, key), `compound.chemicalForm.${key}`, true);
    enumeration(own(o, 'verificationStatus'), statuses, 'compound.verificationStatus');
    const sourceIds = new Set<string>();
    list(own(o, 'dataSources'), 'compound.dataSources', true, (value, path) => {
      const s = object(value, ['sourceId', 'kind', 'reference', 'fields'], path);
      if (!s) return;
      const sid = own(s, 'sourceId');
      string(sid, `${path}.sourceId`);
      if (text(sid)) { if (sourceIds.has(sid)) add('invalid-reference', `${path}.sourceId`); sourceIds.add(sid); }
      enumeration(own(s, 'kind'), sourceKinds, `${path}.kind`);
      string(own(s, 'reference'), `${path}.reference`);
      list(own(s, 'fields'), `${path}.fields`, true, (v, p) => enumeration(v, fields, p));
    });
  }
  // 结构无误才检查来源覆盖与声明一致性，避免对畸形嵌套值继续访问。
  if (errors.length === 0) {
    const c = input as Compound;
    const filled = fields.filter(key => {
      if (key === 'chemicalForm') return c.chemicalForm.saltForm !== null || c.chemicalForm.hydrationState !== null;
      if (key === 'aliases' || key === 'catalogCategories') return (c[key]?.length ?? 0) > 0;
      if (key === 'averageMolarMass' || key === 'monoisotopicMass') return c[key]?.value != null;
      return c[key] != null;
    });
    const covers = (field: CompoundDataField, kind?: DataSourceKind): boolean => c.dataSources.some(s => (!kind || s.kind === kind) && s.fields.includes(field));
    for (const field of filled) if (!covers(field)) add('invalid-reference', `compound.${field}`);
    if (c.verificationStatus === 'external-verified') {
      for (const field of filled) if (!covers(field, 'external-reference')) add('inconsistent-verification', `compound.${field}`);
    } else if (c.verificationStatus === 'formula-calculated') {
      const masses = filled.filter(f => f === 'averageMolarMass' || f === 'monoisotopicMass');
      if (!c.molecularFormula || masses.length === 0 || masses.some(f => !covers(f, 'formula-calculation'))) add('inconsistent-verification', 'compound.verificationStatus');
    } else if (c.verificationStatus === 'user-input' && !c.dataSources.some(s => s.kind === 'user-input')) add('inconsistent-verification', 'compound.verificationStatus');
  }
  const [first, ...rest] = errors;
  return first ? { status: 'error', errors: [first, ...rest] } : { status: 'success', compound: input as Compound };
}
