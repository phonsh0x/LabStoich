import type { DataSourceKind, DensityReference, DensityReferenceField, DensityReferenceValidationError, DensityReferenceValidationResult, CompoundValidationErrorCode } from './types';

const fields: readonly DensityReferenceField[] = ['value', 'referenceTemperatureC', 'compositionCondition', 'applicableTemperatureRangeC'];
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
const own = (o: Record<string, unknown>, k: string): unknown => Object.hasOwn(o, k) ? o[k] : undefined;

/** 仅验证独立参考记录的结构和来源声明，不查询身份、选择密度或执行温度修正。 */
export function validateDensityReference(input: unknown): DensityReferenceValidationResult {
  const errors: DensityReferenceValidationError[] = [];
  const root = typeof input === 'object' && input !== null ? input as Record<string, unknown> : {};
  const cid = own(root, 'compoundId'), rid = own(root, 'id');
  const compoundId = text(cid) ? cid : null, densityReferenceId = text(rid) ? rid : null;
  const add = (code: CompoundValidationErrorCode, path: string): void => { errors.push({ code, path, compoundId, densityReferenceId }); };
  function object(v: unknown, keys: readonly string[], path: string): Record<string, unknown> | null {
    if (v == null) { add('required', path); return null; }
    if (typeof v !== 'object' || Array.isArray(v)) { add('invalid-type', path); return null; }
    const o = v as Record<string, unknown>;
    for (const k of Object.getOwnPropertyNames(o).sort()) if (!keys.includes(k)) add('unexpected-field', `${path}.${k}`);
    for (const k of keys) if (k in o && !Object.hasOwn(o, k)) add('required', `${path}.${k}`);
    return o;
  }
  function string(v: unknown, path: string, nullable = false): void {
    if (v === null && nullable) return;
    if (v == null) add('required', path);
    else if (typeof v !== 'string') add('invalid-type', path);
    else if (!text(v)) add('invalid-value', path);
  }
  function numeric(v: unknown, path: string, temperature = false): void {
    if (v == null) add('required', path);
    else if (typeof v !== 'number') add('invalid-type', path);
    else if (!Number.isFinite(v)) add('not-finite', path);
    else if (temperature ? v < -273.15 : v <= 0) add('out-of-range', path);
  }
  function enumeration(v: unknown, allowed: readonly string[], path: string): void {
    if (v == null) add('required', path);
    else if (typeof v !== 'string') add('invalid-type', path);
    else if (!allowed.includes(v)) add('invalid-value', path);
  }
  function list(v: unknown, path: string, item: (v: unknown, path: string) => void): void {
    if (v == null) { add('required', path); return; }
    if (!Array.isArray(v)) { add('invalid-type', path); return; }
    if (!v.length) add('required', path);
    for (let i = 0; i < v.length; i++) item(Object.hasOwn(v, i) ? v[i] : undefined, `${path}[${i}]`);
  }
  const o = object(input, ['id', 'compoundId', ...fields, 'unit', 'dataSources', 'verificationStatus', 'notes'], 'densityReference');
  if (o) {
    string(own(o, 'id'), 'densityReference.id'); string(own(o, 'compoundId'), 'densityReference.compoundId');
    numeric(own(o, 'value'), 'densityReference.value');
    const unit = own(o, 'unit');
    if (unit == null) add('required', 'densityReference.unit');
    else if (typeof unit !== 'string') add('invalid-type', 'densityReference.unit');
    else if (unit !== 'g/mL') add('invalid-unit', 'densityReference.unit');
    const temperature = own(o, 'referenceTemperatureC');
    if (temperature !== null) numeric(temperature, 'densityReference.referenceTemperatureC', true);
    const ids = new Set<string>();
    list(own(o, 'dataSources'), 'densityReference.dataSources', (v, path) => {
      const s = object(v, ['sourceId', 'kind', 'reference', 'fields', 'sourceUrl'], path);
      if (!s) return;
      const id = own(s, 'sourceId'); string(id, `${path}.sourceId`);
      if (text(id)) { if (ids.has(id)) add('invalid-reference', `${path}.sourceId`); ids.add(id); }
      enumeration(own(s, 'kind'), ['external-reference', 'user-input', 'formula-calculation'], `${path}.kind`);
      string(own(s, 'reference'), `${path}.reference`);
      list(own(s, 'fields'), `${path}.fields`, (f, p) => enumeration(f, fields, p));
      if (Object.hasOwn(s, 'sourceUrl')) {
        const url = s.sourceUrl; string(url, `${path}.sourceUrl`, true);
        if (text(url)) {
          try { if (!['http:', 'https:'].includes(new URL(url).protocol) || url.trim() !== url) add('invalid-value', `${path}.sourceUrl`); }
          catch { add('invalid-value', `${path}.sourceUrl`); }
        }
      }
    });
    enumeration(own(o, 'verificationStatus'), ['external-verified', 'formula-calculated', 'user-input', 'unverified', 'conflict'], 'densityReference.verificationStatus');
    string(own(o, 'compositionCondition'), 'densityReference.compositionCondition', true);
    const range = own(o, 'applicableTemperatureRangeC');
    if (range !== null) {
      const before = errors.length;
      const r = object(range, ['min', 'max'], 'densityReference.applicableTemperatureRangeC');
      if (r) {
        numeric(own(r, 'min'), 'densityReference.applicableTemperatureRangeC.min', true);
        numeric(own(r, 'max'), 'densityReference.applicableTemperatureRangeC.max', true);
        if (errors.length === before) {
          const min = r.min as number, max = r.max as number;
          if (min > max) add('out-of-range', 'densityReference.applicableTemperatureRangeC');
          else if (typeof temperature === 'number' && Number.isFinite(temperature) && (temperature < min || temperature > max)) add('out-of-range', 'densityReference.referenceTemperatureC');
        }
      }
    }
    string(own(o, 'notes'), 'densityReference.notes', true);
  }
  if (!errors.length) {
    const d = input as DensityReference;
    const filled = fields.filter(f => d[f] !== null);
    const covers = (field: DensityReferenceField, kind?: DataSourceKind): boolean => d.dataSources.some(s => (!kind || s.kind === kind) && s.fields.includes(field));
    for (const f of filled) if (!covers(f)) add('invalid-reference', `densityReference.${f}`);
    if (d.verificationStatus === 'external-verified') {
      for (const f of filled) if (!covers(f, 'external-reference')) add('inconsistent-verification', `densityReference.${f}`);
    } else if (d.verificationStatus === 'formula-calculated' && !covers('value', 'formula-calculation')) add('inconsistent-verification', 'densityReference.verificationStatus');
    else if (d.verificationStatus === 'user-input' && !d.dataSources.some(s => s.kind === 'user-input')) add('inconsistent-verification', 'densityReference.verificationStatus');
  }
  const [first, ...rest] = errors;
  return first ? { status: 'error', errors: [first, ...rest] } : { status: 'success', densityReference: input as DensityReference };
}
