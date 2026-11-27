import type {
  CalculationError,
  CalculationErrorCode,
  CalculationErrorField,
  CalculationInput,
  CalculationValidationResult,
} from './types';

type DataObject = Record<string, unknown>;

function isObject(value: unknown): value is DataObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownValue(object: DataObject, key: string): unknown {
  return Object.hasOwn(object, key) ? object[key] : undefined;
}

/** 验证普通数据对象，不解析字符串、不修改输入、不执行公式。 */
export function validateCalculationInput(input: unknown): CalculationValidationResult {
  if (!isObject(input)) {
    return {
      status: 'error',
      errors: [{ code: input == null ? 'required' : 'invalid-type', field: 'input', reagentId: null, path: 'input' }],
    };
  }

  const errors: CalculationError[] = [];
  function add(code: CalculationErrorCode, field: CalculationErrorField, path: string, reagentId: string | null = null): void {
    errors.push({ code, field, reagentId, path });
  }

  function checkKeys(object: DataObject, allowed: readonly string[], field: CalculationErrorField, path: string, id: string | null = null): void {
    for (const key of Object.getOwnPropertyNames(object).sort()) {
      if (!allowed.includes(key)) add('unexpected-field', field, path ? `${path}.${key}` : key, id);
    }
  }

  function checkId(value: unknown, field: CalculationErrorField, path: string): string | null {
    if (value == null || (typeof value === 'string' && value.trim() === '')) {
      add('required', field, path);
    } else if (typeof value !== 'string') {
      add('invalid-type', field, path);
    } else {
      return value; // ID不透明，不trim或更改大小写。
    }
    return null;
  }

  function checkNumber(value: unknown, rule: 'non-negative' | 'positive' | 'fraction', field: CalculationErrorField, path: string, id: string | null = null, nullable = false): void {
    if (value === null && nullable) return;
    if (value == null) {
      add('required', field, path, id);
    } else if (typeof value !== 'number') {
      add('invalid-type', field, path, id);
    } else if (!Number.isFinite(value)) {
      add('not-finite', field, path, id);
    } else if (rule === 'non-negative' ? value < 0 : value <= 0 || (rule === 'fraction' && value > 1)) {
      add('out-of-range', field, path, id);
    }
  }

  function checkLiteral(value: unknown, expected: string, code: 'invalid-unit' | 'invalid-mass-kind', path: string, id: string | null): void {
    if (value == null) add('required', 'averageMolarMass', path, id);
    else if (typeof value !== 'string') add('invalid-type', 'averageMolarMass', path, id);
    else if (value !== expected) add(code, 'averageMolarMass', path, id);
  }

  checkKeys(input, ['baseReagentId', 'baseMassMg', 'reagents'], 'input', '');
  const baseId = checkId(ownValue(input, 'baseReagentId'), 'baseReagentId', 'baseReagentId');
  checkNumber(ownValue(input, 'baseMassMg'), 'non-negative', 'baseMassMg', 'baseMassMg');
  const rows = ownValue(input, 'reagents');
  const ids = new Set<string>();

  if (rows == null) {
    add('required', 'reagents', 'reagents');
  } else if (!Array.isArray(rows)) {
    add('invalid-type', 'reagents', 'reagents');
  } else if (rows.length === 0) {
    add('empty-reagents', 'reagents', 'reagents');
  } else {
    // 显式遍历下标，使稀疏数组的空洞也产生可定位错误。
    for (let index = 0; index < rows.length; index += 1) {
      const row: unknown = rows[index];
      const path = `reagents[${index}]`;
      if (!isObject(row)) {
        add('invalid-type', 'reagents', path);
        continue;
      }
      const idValue = ownValue(row, 'id');
      const rowId = typeof idValue === 'string' && idValue.trim() !== '' ? idValue : null;
      checkKeys(row, ['id', 'equivalents', 'averageMolarMass', 'purityFraction', 'densityGPerMl'], 'reagents', path, rowId);
      const id = checkId(idValue, 'id', `${path}.id`);
      if (id !== null) {
        if (ids.has(id)) add('duplicate-reagent-id', 'id', `${path}.id`, id);
        ids.add(id);
      }
      checkNumber(ownValue(row, 'equivalents'), 'positive', 'equivalents', `${path}.equivalents`, rowId);
      const mw = ownValue(row, 'averageMolarMass');
      const mwPath = `${path}.averageMolarMass`;
      if (mw == null) {
        add('required', 'averageMolarMass', mwPath, rowId);
      } else if (!isObject(mw)) {
        add('invalid-type', 'averageMolarMass', mwPath, rowId);
      } else {
        checkKeys(mw, ['kind', 'unit', 'value'], 'averageMolarMass', mwPath, rowId);
        checkLiteral(ownValue(mw, 'kind'), 'average', 'invalid-mass-kind', `${mwPath}.kind`, rowId);
        checkLiteral(ownValue(mw, 'unit'), 'g/mol', 'invalid-unit', `${mwPath}.unit`, rowId);
        checkNumber(ownValue(mw, 'value'), 'positive', 'averageMolarMass', `${mwPath}.value`, rowId);
      }
      checkNumber(ownValue(row, 'purityFraction'), 'fraction', 'purityFraction', `${path}.purityFraction`, rowId);
      checkNumber(ownValue(row, 'densityGPerMl'), 'positive', 'densityGPerMl', `${path}.densityGPerMl`, rowId, true);
    }
    if (baseId !== null && !ids.has(baseId)) add('base-not-found', 'baseReagentId', 'baseReagentId');
  }

  const [first, ...rest] = errors;
  if (first !== undefined) return { status: 'error', errors: [first, ...rest] };
  // 上述检查覆盖全部自身必填字段、字面量、数值和关联；不转换或复制输入。
  return { status: 'success', input: input as unknown as CalculationInput };
}
