import { inspectCas } from '../chemistry/validation';
import type { FieldEvidence, FieldMapping, ImportField, ImportIssue } from './preview-types';
import type { ImportSourceCoordinate, ParsedCell } from './types';

type IssueReporter = (code: string, severity: ImportIssue['severity'], message: string, field?: ImportField) => void;

const unknownText = new Set(['', '—', '-', '未注明', '未知', '未提供', 'n/a', 'na', 'unknown']);
export const isUnknownText = (value: string) => unknownText.has(value.normalize('NFKC').trim().toLowerCase());
const identifierFields = new Set<ImportField>(['cas', 'batchNumber', 'bottleNumber', 'catalogNumber']);
const numericPrefix = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/;
const densityUnit = (value: string) => /^g\s*\/\s*ml$/i.test(value);

export function interpretField(
  mapping: FieldMapping, target: ImportField, columnIndex: number, cell: ParsedCell | null,
  source: ImportSourceCoordinate, report: IssueReporter, rowDensityUnit: string | null,
): FieldEvidence {
  const raw = cell?.raw ?? null;
  const result = (state: FieldEvidence['state'], value: FieldEvidence['value'] = null, unit: string | null = null): FieldEvidence =>
    ({ source, target, columnIndex, cell, raw, state, value, unit });
  const reject = (code: string, message: string, severity: ImportIssue['severity'] = 'warning') => {
    report(code, severity, message, target);
    return result('invalid');
  };

  if (cell?.kind === 'formula' || cell?.kind === 'error') {
    return reject('unsafe-cell-value', '公式及错误单元格只作源证据，缓存值不可映射。');
  }
  if (raw === null) return result('missing');
  if (typeof raw === 'boolean') return reject('invalid-field-type', '布尔值不可映射到此字段。');
  if (identifierFields.has(target) && typeof raw !== 'string') {
    return reject('numeric-identifier', '数字单元格可能已丢失标识符精度或前导零，须核对源数据。', 'review');
  }
  const normalized = String(raw).normalize('NFKC').trim();
  if (isUnknownText(normalized)) return result('missing');
  const numericText = numericPrefix.exec(normalized)?.[0];
  const suffix = numericText ? normalized.slice(numericText.length).trim() : '';
  const signedValue = numericText && /^(?:%|mg|g|kg|µl|μl|ml|l|g\s*\/\s*(?:ml|mol)|°\s*c)?$/i.test(suffix);
  if (/^[=@]/.test(normalized) || (/^[+-]/.test(normalized) && !signedValue)) {
    return reject('formula-like-text', '疑似公式文本已保留作证据，不进入候选字段。');
  }
  if (target === 'cas') {
    const value = normalized.replace(/[\u2010\u2011\u2013\u2212]/g, '-');
    const status = inspectCas(value);
    if (status !== 'valid') {
      return reject(status === 'format' ? 'invalid-cas-format' : 'invalid-cas-checksum',
        status === 'format' ? 'CAS 格式错误。' : 'CAS 校验位错误。', 'review');
    }
    return result('valid', value);
  }
  const value = numericText === undefined ? NaN : Number(numericText);
  // 由非零词法数值下溢形成的零不可视为显式零。
  const finite = Number.isFinite(value) && (value !== 0 || !/[1-9]/.test((numericText ?? '').split(/[eE]/)[0] ?? ''));
  if (target === 'averageMolarMass') {
    if (!finite || value <= 0 || (suffix && !/^g\s*\/\s*mol$/i.test(suffix))) {
      return reject('invalid-molar-mass', '平均摩尔质量须为有限正数，单位为 g/mol。');
    }
    if (!suffix && mapping.averageMolarMassUnit !== 'g/mol') {
      report('molar-mass-unit-unconfirmed', 'review', '确认列单位为 g/mol 后才能采纳平均摩尔质量。', target);
      return result('unconfirmed', value);
    }
    return result('valid', value, 'g/mol');
  }
  if (target === 'purity') {
    if (!finite || (suffix && suffix !== '%')) return reject('invalid-purity', '纯度数值或单位无效。');
    const scale = suffix === '%' ? 'percent' : mapping.purityScale;
    if (suffix === '%' && mapping.purityScale === 'fraction') {
      report('purity-scale-conflict', 'review', '单元格百分数与已确认的列小数比例冲突。', target);
      return result('unconfirmed', value, 'percent');
    }
    const percent = scale === 'fraction' ? value * 100 : value;
    if (value < 0 || (scale && percent > 100)) return reject('invalid-purity', '纯度须在对应比例的有效范围内。');
    if (!scale || mapping.purityKind === 'unknown') {
      report('purity-kind-unconfirmed', 'warning', '纯度语义或比例未确认，保留声明供复核。', target);
      return result('unconfirmed', value, scale);
    }
    return result('valid', percent, 'percent');
  }
  if (target === 'densityUnit') {
    if (!densityUnit(normalized)) return reject('invalid-density-unit', '本版本仅接受明确的 g/mL。', 'review');
    return result('valid', 'g/mL');
  }
  if (target === 'densityValue') {
    if (!finite || value <= 0) return reject('invalid-density', '密度须为有限正数。');
    if ((suffix && !densityUnit(suffix)) || (rowDensityUnit && !densityUnit(rowDensityUnit))) {
      return reject('density-unit-conflict', '不支持的密度单位或行内单位冲突。', 'review');
    }
    if (!suffix && !rowDensityUnit && !mapping.densityUnit) {
      report('density-unit-unconfirmed', 'review', '密度缺少明确的单位。', target);
      return result('unconfirmed', value);
    }
    return result('valid', value, 'g/mL');
  }
  if (target === 'referenceTemperatureC') {
    if (!finite || value < -273.15 || (suffix && !/^(?:°\s*C|℃)$/i.test(suffix))) {
      return reject('invalid-reference-temperature', '参考温度须为有限摄氏度数值且不低于绝对零度。', 'review');
    }
    return result('valid', value, '°C');
  }
  if (target === 'specification' && finite && /^(?:mg|g|kg|µl|μl|ml|l)$/i.test(suffix)) {
    return result('valid', value, suffix);
  }

  if (typeof raw !== 'string') return reject('invalid-field-type', '此字段需要原始文本。');
  return result('valid', identifierFields.has(target) ? raw.trim() : normalized);
}
