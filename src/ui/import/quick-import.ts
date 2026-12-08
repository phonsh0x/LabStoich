import type { CatalogEntry } from '../../catalog/types';
import { validateDensityReference } from '../../chemistry/density-reference';
import type { Compound, CompoundDataField, DensityReference, DensityReferenceField } from '../../chemistry/types';
import { inspectCas, validateCompound } from '../../chemistry/validation';
import { recommendFieldMapping } from '../../import/mapping';
import type {
  CompoundIdentity,
  FieldMapping,
  ImportDecision,
  ImportPreview,
  ImportPreviewRow,
} from '../../import/preview-types';
import type { ParsedSheet } from '../../import/types';
import type { InventoryDensityBinding } from '../../inventory/density-binding';
import type { InventoryItem } from '../../inventory/types';
import { validateInventoryItem } from '../../inventory/validation';
import { createInventoryRepository } from '../../storage/inventory-repository';
import type { InventoryArchive, InventoryWritePlan } from '../../storage/inventory-types';
import { announceInventoryChange } from '../inventory-events';

const MAX_AI_PASTE_CHARS = 512 * 1024;
const MAX_AI_ROWS = 2000;
const UNSAFE_TEXT_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f<>]/;
const FORMULA_PREFIX_RE = /^[=@]/;
const NUMERIC_PREFIX_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:\s*(.*))?$/;

export interface QuickPreviewPlan {
  readonly importableCount: number;
  readonly skippedBlankCount: number;
  readonly skippedInvalidCount: number;
  readonly duplicateCount: number;
  readonly skippedDuplicateCount: number;
  readonly decisions: readonly ImportDecision[];
}

export interface BatchItemHealth {
  readonly inventoryItemId: string;
  readonly compoundId: string | null;
  readonly name: string;
  readonly cas: string | null;
  readonly mw: number | null;
  readonly formula: string | null;
  readonly hasDensity: boolean;
  readonly missingMw: boolean;
  readonly missingCas: boolean;
  readonly missingDensity: boolean;
}

export interface BatchMissingReport {
  readonly totalItems: number;
  readonly missingMwCount: number;
  readonly missingCasCount: number;
  readonly missingDensityCount: number;
  readonly missingAnyCount: number;
  readonly items: readonly BatchItemHealth[];
}

export interface BackfillDensityPatch {
  readonly value: number;
  readonly temperatureC: number | null;
  readonly condition: string;
  readonly source: string;
}

export interface BackfillFieldPatch {
  readonly mw?: number;
  readonly cas?: string;
  readonly formula?: string;
  readonly density?: BackfillDensityPatch;
}

export interface BackfillUpdate {
  readonly inventoryItemId: string;
  readonly name: string;
  readonly matchReason: string;
  readonly patch: BackfillFieldPatch;
}

export interface AiBackfillParseResult {
  readonly updates: readonly BackfillUpdate[];
  readonly skippedExistingCount: number;
  readonly unmatchedNames: readonly string[];
  readonly rejectedMessages: readonly string[];
}

export interface BackfillSourceMeta {
  readonly kind: 'external-reference' | 'user-input';
  readonly reference: string;
}

export function normalizeMatchKey(text: string | null | undefined): string {
  return (text ?? '').normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeCasText(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.normalize('NFKC').trim().replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-');
  if (!cleaned || UNSAFE_TEXT_RE.test(cleaned)) return null;
  return inspectCas(cleaned) === 'valid' ? cleaned : null;
}

/** 极速模式自动挑选最佳表头行：优先包含名称列且自动识别列数最多的候选行。 */
export function pickBestHeaderRow(sheet: ParsedSheet): number {
  const candidates = sheet.headerCandidates.length > 0 ? sheet.headerCandidates : [1];
  let bestRow = candidates[0] ?? 1;
  let bestScore = -1;
  for (const rowNumber of candidates) {
    const rec = recommendFieldMapping(sheet, [rowNumber]);
    const hasName = rec.columns.some((col) => col.target === 'name' || col.target === 'nameZh' || col.target === 'nameEn');
    const score = (hasName ? 1000 : 0) + rec.columns.length;
    if (score > bestScore) {
      bestScore = score;
      bestRow = rowNumber;
    }
  }
  return bestRow;
}

/** 极速模式默认映射：识别到 MW/密度列时默认启用标准单位 g/mol 与 g/mL，减少手工勾选负担。 */
export function buildQuickMapping(sheet: ParsedSheet, headerRow: number): FieldMapping {
  const recommendation = recommendFieldMapping(sheet, [headerRow]);
  const { columns } = recommendation;
  const hasMw = columns.some((col) => col.target === 'averageMolarMass');
  const hasDensity = columns.some((col) => col.target === 'densityValue');
  return {
    sheetId: sheet.sheetId,
    columns,
    averageMolarMassUnit: hasMw ? 'g/mol' : null,
    purityKind: 'unknown',
    purityScale: null,
    densityUnit: hasDensity ? 'g/mL' : null,
  };
}

function isEffectivelyBlankRow(row: ImportPreviewRow): boolean {
  return row.fields.length > 0 && row.fields.every((field) => field.state === 'missing');
}

function identityFromCandidate(compound: Compound): CompoundIdentity {
  return {
    preferredName: compound.preferredName,
    nameZh: compound.nameZh ?? null,
    nameEn: compound.nameEn ?? null,
    aliases: compound.aliases,
    cas: compound.cas ?? null,
    averageMolarMass: compound.averageMolarMass ?? null,
    chemicalForm: compound.chemicalForm,
  };
}

function cleanSingleCompoundMatch(row: ImportPreviewRow): string | null {
  const blocked = row.issues.some((issue) =>
    ['invalid-cas-format', 'invalid-cas-checksum', 'solvation-unmodeled'].includes(issue.code),
  );
  if (blocked) return null;
  const identityMatches = row.compoundMatches.filter((match) =>
    match.reasons.some((reason) => reason !== 'near-mw') && match.conflicts.length === 0,
  );
  return identityMatches.length === 1 ? identityMatches[0]!.compoundId : null;
}

/**
 * 极速导入自动策略：
 * - 纯空行（包括源表全空行及全部映射列均为空的行）静默跳过并单独计数
 * - 缺少品名等 blocked 行自动跳过并计入无法导入条数
 * - 重复候选支持一键跳过或保留为独立库存瓶
 * - 其余有效行自动按「精确匹配已有化合物 > 新建化合物 > 保留未关联」构造正式 ImportDecision
 */
export function analyzeQuickPreview(preview: ImportPreview, skipDuplicates: boolean): QuickPreviewPlan {
  const rawBlankRows = Math.max(0, preview.stats.sourceRows - preview.rows.length);
  let extraBlankRows = 0;
  let skippedInvalidCount = 0;
  let duplicateCount = 0;
  let skippedDuplicateCount = 0;
  let importableCount = 0;
  const decisions: ImportDecision[] = [];

  for (const row of preview.rows) {
    if (isEffectivelyBlankRow(row)) {
      extraBlankRows += 1;
      decisions.push({ rowKey: row.rowKey, action: 'skip' });
      continue;
    }

    if (row.status === 'blocked' || !row.itemCandidate) {
      skippedInvalidCount += 1;
      decisions.push({ rowKey: row.rowKey, action: 'skip' });
      continue;
    }

    const hasDup = row.duplicateMatches.length > 0;
    if (hasDup) {
      duplicateCount += 1;
      if (skipDuplicates) {
        skippedDuplicateCount += 1;
        decisions.push({ rowKey: row.rowKey, action: 'skip' });
        continue;
      }
    }

    const ackCodes = [...new Set(row.issues.filter((issue) => issue.severity !== 'info').map((issue) => issue.code))];
    const linkedId = cleanSingleCompoundMatch(row);
    const compoundDecision: Extract<ImportDecision, { action: 'create-item' }>['compound'] = linkedId
      ? { action: 'link-existing', compoundId: linkedId }
      : row.compoundCandidate
        ? { action: 'create-compound', identity: identityFromCandidate(row.compoundCandidate) }
        : { action: 'leave-unlinked' };

    decisions.push({
      rowKey: row.rowKey,
      action: 'create-item',
      compound: compoundDecision,
      acknowledgedIssueCodes: ackCodes,
      ...(hasDup ? { independentBottleReason: '极速导入保留独立库存瓶' } : {}),
    });
    importableCount += 1;
  }

  return {
    importableCount,
    skippedBlankCount: rawBlankRows + extraBlankRows,
    skippedInvalidCount,
    duplicateCount,
    skippedDuplicateCount,
    decisions,
  };
}

/** 统计本批刚导入记录的缺失字段（MW、CAS、密度）。 */
export function inspectBatchMissing(archive: InventoryArchive, itemIds: readonly string[]): BatchMissingReport {
  const itemById = new Map(archive.items.map((item) => [item.inventoryItemId, item]));
  const compoundById = new Map(archive.compounds.map((compound) => [compound.compoundId, compound]));
  const bindingByItemId = new Map(archive.densityBindings.map((binding) => [binding.inventoryItemId, binding]));
  const refsByCompoundId = new Set(archive.densityReferences.map((ref) => ref.compoundId));

  const items: BatchItemHealth[] = [];
  let missingMwCount = 0;
  let missingCasCount = 0;
  let missingDensityCount = 0;
  let missingAnyCount = 0;

  for (const id of itemIds) {
    const item = itemById.get(id);
    if (!item) continue;
    const compound = item.compoundId ? compoundById.get(item.compoundId) ?? null : null;
    const binding = bindingByItemId.get(item.inventoryItemId);
    const hasDensity = Boolean(
      binding?.bottleDensity ||
        (binding && binding.referenceIds.length > 0) ||
        (compound && refsByCompoundId.has(compound.compoundId)),
    );
    const mw = compound?.averageMolarMass?.value ?? null;
    const cas = compound?.cas ?? null;
    const formula = compound?.molecularFormula ?? null;
    const name = compound?.preferredName ?? item.originalImportName ?? '未命名试剂';

    const missingMw = mw === null;
    const missingCas = cas === null;
    const missingDensity = !hasDensity;
    if (missingMw) missingMwCount += 1;
    if (missingCas) missingCasCount += 1;
    if (missingDensity) missingDensityCount += 1;
    if (missingMw || missingCas || missingDensity) missingAnyCount += 1;

    items.push({
      inventoryItemId: item.inventoryItemId,
      compoundId: item.compoundId,
      name,
      cas,
      mw,
      formula,
      hasDensity,
      missingMw,
      missingCas,
      missingDensity,
    });
  }

  return {
    totalItems: items.length,
    missingMwCount,
    missingCasCount,
    missingDensityCount,
    missingAnyCount,
    items,
  };
}

/**
 * 补全办法一：使用内置 1,888 化合物库进行高置信度离线匹配。
 * - 精确 CAS 优先，其次规范化品名（唯一匹配，不模糊猜测）
 * - 只填补空白字段，绝不覆盖原表已有数值
 */
export function matchBatchWithCatalog(
  records: readonly BatchItemHealth[],
  catalogEntries: readonly CatalogEntry[],
): readonly BackfillUpdate[] {
  const byCas = new Map<string, CatalogEntry | 'ambiguous'>();
  const byName = new Map<string, CatalogEntry | 'ambiguous'>();

  const register = (map: Map<string, CatalogEntry | 'ambiguous'>, key: string, entry: CatalogEntry) => {
    if (!key) return;
    const existing = map.get(key);
    if (existing === undefined) map.set(key, entry);
    else if (existing !== entry) map.set(key, 'ambiguous');
  };

  for (const entry of catalogEntries) {
    if (entry.record?.form.kind === 'solution') continue;
    const { compound } = entry;
    const cas = normalizeCasText(compound.cas);
    if (cas) register(byCas, cas, entry);
    for (const rawName of [compound.preferredName, compound.nameZh, compound.nameEn, ...compound.aliases]) {
      register(byName, normalizeMatchKey(rawName), entry);
    }
  }

  const updates: BackfillUpdate[] = [];
  for (const record of records) {
    if (!record.missingMw && !record.missingCas && !record.missingDensity) continue;

    let matched: CatalogEntry | null = null;
    let matchReason = '';

    const recCas = normalizeCasText(record.cas);
    if (recCas) {
      const hit = byCas.get(recCas);
      if (hit && hit !== 'ambiguous') {
        matched = hit;
        matchReason = `CAS 精确匹配 (${recCas})`;
      }
    }
    if (!matched) {
      const nameKey = normalizeMatchKey(record.name);
      const hit = byName.get(nameKey);
      if (hit && hit !== 'ambiguous') {
        matched = hit;
        matchReason = `品名精确匹配 (${hit.compound.preferredName})`;
      }
    }
    if (!matched) continue;

    const patch: {
      mw?: number;
      cas?: string;
      formula?: string;
      density?: BackfillDensityPatch;
    } = {};

    const catMw = matched.compound.averageMolarMass?.value ?? null;
    if (record.missingMw && catMw !== null && Number.isFinite(catMw) && catMw > 0) {
      patch.mw = catMw;
    }
    const catCas = normalizeCasText(matched.compound.cas);
    if (record.missingCas && catCas !== null) {
      patch.cas = catCas;
    }
    if (!record.formula && matched.compound.molecularFormula) {
      patch.formula = matched.compound.molecularFormula;
    }
    const catDensity = matched.record?.density ?? null;
    if (record.missingDensity && catDensity && Number.isFinite(catDensity.value) && catDensity.value > 0) {
      const evidence = matched.record?.sources.find((src) => src.fields.includes('density'));
      patch.density = {
        value: catDensity.value,
        temperatureC: catDensity.temperatureC,
        condition: catDensity.condition || '内置化合物库参考密度',
        source: evidence ? `${evidence.provider} · ${evidence.record} · ${evidence.url}` : `内置化合物库 · ${matched.compound.compoundId}`,
      };
    }

    if (patch.mw !== undefined || patch.cas !== undefined || patch.density !== undefined) {
      updates.push({
        inventoryItemId: record.inventoryItemId,
        name: record.name,
        matchReason,
        patch,
      });
    }
  }
  return updates;
}

/** 生成 100% 离线可复制的缺失清单与 AI 提示词。 */
export function buildAiBackfillPrompt(records: readonly BatchItemHealth[]): string {
  const missing = records.filter((item) => item.missingMw || item.missingCas || item.missingDensity);
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const item of missing) {
    const key = normalizeMatchKey(item.name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const need = [
      item.missingMw ? 'MW' : null,
      item.missingCas ? 'CAS' : null,
      item.missingDensity ? '密度(液体填写,固体留空)' : null,
    ].filter(Boolean).join('/');
    const known = [
      item.cas ? `已知CAS:${item.cas}` : null,
      item.mw !== null ? `已知MW:${item.mw}` : null,
    ].filter(Boolean).join('，');
    lines.push(`- ${item.name}${known ? `（${known}）` : ''} [缺: ${need}]`);
  }

  return [
    '请帮我补全以下化学试剂缺失的基础物性数据，用于实验室离线投料台账：',
    '',
    '严格要求：',
    '1. 只返回确有把握的标准数值；不确定的字段（如固体密度、盐型/水合态不明确的 MW 或 CAS）请留空（null 或空字符串），严禁编造或猜测。',
    '2. 输出为纯 JSON 数组（不要夹杂多余解释），字段固定为：name（原样保留品名）、mw（平均摩尔质量，单位 g/mol，正数）、cas（标准 CAS 号）、density（液体密度，单位 g/mL，正数，固体留 null）。',
    '   示例：[{"name":"乙醇","mw":46.07,"cas":"64-17-5","density":0.789}]',
    '',
    '待补全试剂清单：',
    ...lines,
  ].join('\n');
}

function cleanPlainText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.normalize('NFKC').trim();
  if (!text || text.length > 200) return null;
  if (UNSAFE_TEXT_RE.test(text) || FORMULA_PREFIX_RE.test(text)) return null;
  return text;
}

function parsePositiveNumber(raw: unknown, max: number, unitRe: RegExp): number | 'empty' | 'invalid' {
  if (raw === null || raw === undefined) return 'empty';
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw > 0 && raw <= max ? raw : 'invalid';
  }
  if (typeof raw !== 'string') return 'invalid';
  const trimmed = raw.normalize('NFKC').trim();
  if (!trimmed || /^(?:null|n\/a|na|none|无|未知|—|-|空)$/i.test(trimmed)) return 'empty';
  if (UNSAFE_TEXT_RE.test(trimmed) || FORMULA_PREFIX_RE.test(trimmed)) return 'invalid';
  const match = NUMERIC_PREFIX_RE.exec(trimmed);
  if (!match) return 'invalid';
  const value = Number(match[1]);
  const suffix = (match[2] ?? '').trim();
  if (!Number.isFinite(value) || value <= 0 || value > max) return 'invalid';
  if (suffix && !unitRe.test(suffix)) return 'invalid';
  return value;
}

function stripCodeFences(input: string): string {
  const trimmed = input.trim();
  const fenced = /^```(?:json|tsv|csv|txt|text)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(trimmed);
  return fenced ? fenced[1]!.trim() : trimmed;
}

interface ParsedAiRow {
  readonly name: string;
  readonly mwRaw: unknown;
  readonly casRaw: unknown;
  readonly densityRaw: unknown;
}

function extractAiRows(rawText: string, rejectedMessages: string[]): ParsedAiRow[] {
  const cleaned = stripCodeFences(rawText);
  if (!cleaned) return [];

  if (cleaned.startsWith('[') || cleaned.startsWith('{')) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      rejectedMessages.push('JSON 格式无法解析，请确认粘贴完整内容或改用制表符格式。');
      return [];
    }
    const list = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)['items'])
        ? (parsed as Record<string, unknown>)['items'] as unknown[]
        : parsed && typeof parsed === 'object' && Array.isArray((parsed as Record<string, unknown>)['data'])
          ? (parsed as Record<string, unknown>)['data'] as unknown[]
          : null;
    if (!list) {
      rejectedMessages.push('JSON 根节点应为数组（如 [{"name":"...","mw":...}]）。');
      return [];
    }
    const rows: ParsedAiRow[] = [];
    for (const [index, entry] of list.slice(0, MAX_AI_ROWS).entries()) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        rejectedMessages.push(`第 ${index + 1} 项不是合法对象，已忽略。`);
        continue;
      }
      const obj = entry as Record<string, unknown>;
      const rawName = obj['name'] ?? obj['品名'] ?? obj['试剂名称'] ?? obj['名称'] ?? obj['compound'];
      const name = cleanPlainText(rawName);
      if (!name) {
        rejectedMessages.push(`第 ${index + 1} 项品名无效或包含非法字符，已拒绝。`);
        continue;
      }
      rows.push({
        name,
        mwRaw: obj['mw'] ?? obj['MW'] ?? obj['molarMass'] ?? obj['averageMolarMass'] ?? obj['分子量'] ?? obj['摩尔质量'] ?? null,
        casRaw: obj['cas'] ?? obj['CAS'] ?? obj['casNo'] ?? obj['CAS号'] ?? null,
        densityRaw: obj['density'] ?? obj['密度'] ?? obj['densityGPerMl'] ?? null,
      });
    }
    return rows;
  }

  // 制表符（TSV）或竖线分隔：品名 \t MW \t CAS \t 密度
  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, MAX_AI_ROWS);
  const rows: ParsedAiRow[] = [];
  for (const [index, line] of lines.entries()) {
    const delimiter = line.includes('\t') ? '\t' : line.includes('|') ? '|' : null;
    if (!delimiter) {
      if (index === 0 && /品名|名称|name/i.test(line)) continue;
      rejectedMessages.push(`第 ${index + 1} 行缺少制表符分隔，已忽略。`);
      continue;
    }
    const parts = line.split(delimiter).map((part) => part.trim());
    if (delimiter === '|' && parts[0] === '') parts.shift();
    if (delimiter === '|' && parts.at(-1) === '') parts.pop();
    if (parts.every((part) => /^-+$/.test(part))) continue; // Markdown 表格分隔线
    if (index === 0 && /^(?:品名|名称|试剂名称|name)$/i.test(parts[0] ?? '')) continue;
    const name = cleanPlainText(parts[0]);
    if (!name) {
      rejectedMessages.push(`第 ${index + 1} 行品名无效或包含非法字符，已拒绝。`);
      continue;
    }
    rows.push({
      name,
      mwRaw: parts[1] ?? null,
      casRaw: parts[2] ?? null,
      densityRaw: parts[3] ?? null,
    });
  }
  return rows;
}

/**
 * 补全办法二：解析用户粘贴的 AI 补全文本（支持 JSON 数组与制表符格式）。
 * - 严格校验 MW 正数、CAS 格式与校验位、密度正数，拒绝含 HTML/公式注入文本
 * - 仅匹配本批导入记录，且只填补空白字段、绝不覆盖原表已有值
 */
export function parseAiBackfillInput(
  rawText: string,
  records: readonly BatchItemHealth[],
): AiBackfillParseResult {
  const rejectedMessages: string[] = [];
  if (rawText.length > MAX_AI_PASTE_CHARS) {
    return {
      updates: [],
      skippedExistingCount: 0,
      unmatchedNames: [],
      rejectedMessages: ['粘贴内容超过 512 KB 上限，请分批处理。'],
    };
  }

  const parsedRows = extractAiRows(rawText, rejectedMessages);
  const recordsByName = new Map<string, BatchItemHealth[]>();
  for (const record of records) {
    const key = normalizeMatchKey(record.name);
    if (!key) continue;
    const list = recordsByName.get(key) ?? [];
    list.push(record);
    recordsByName.set(key, list);
  }

  const updatesByItem = new Map<string, BackfillUpdate>();
  const unmatchedNames: string[] = [];
  let skippedExistingCount = 0;

  for (const row of parsedRows) {
    const targets = recordsByName.get(normalizeMatchKey(row.name));
    if (!targets || targets.length === 0) {
      unmatchedNames.push(row.name);
      continue;
    }

    const mwParsed = parsePositiveNumber(row.mwRaw, 100_000, /^g\s*\/\s*mol$/i);
    if (mwParsed === 'invalid') rejectedMessages.push(`「${row.name}」的 MW 无效，已忽略该字段。`);

    let casParsed: string | null = null;
    if (row.casRaw !== null && row.casRaw !== undefined && String(row.casRaw).trim() !== '' && !/^(?:null|n\/a|na|none|无|未知|—|-|空)$/i.test(String(row.casRaw).trim())) {
      const checkedCas = typeof row.casRaw === 'string' ? normalizeCasText(row.casRaw) : null;
      if (checkedCas) casParsed = checkedCas;
      else rejectedMessages.push(`「${row.name}」的 CAS 号格式或校验位无效，已忽略该字段。`);
    }

    const densityParsed = parsePositiveNumber(row.densityRaw, 30, /^g\s*\/\s*ml$/i);
    if (densityParsed === 'invalid') rejectedMessages.push(`「${row.name}」的密度无效，已忽略该字段。`);

    for (const target of targets) {
      const patch: {
        mw?: number;
        cas?: string;
        density?: BackfillDensityPatch;
      } = {};
      let hadExistingConflict = false;

      if (typeof mwParsed === 'number') {
        if (target.missingMw) patch.mw = mwParsed;
        else hadExistingConflict = true;
      }
      if (casParsed !== null) {
        if (target.missingCas) patch.cas = casParsed;
        else hadExistingConflict = true;
      }
      if (typeof densityParsed === 'number') {
        if (target.missingDensity) {
          patch.density = {
            value: densityParsed,
            temperatureC: null,
            condition: 'AI 离线补全参考密度（待核验）',
            source: '离线粘贴补全',
          };
        } else {
          hadExistingConflict = true;
        }
      }

      if (patch.mw !== undefined || patch.cas !== undefined || patch.density !== undefined) {
        updatesByItem.set(target.inventoryItemId, {
          inventoryItemId: target.inventoryItemId,
          name: target.name,
          matchReason: '离线粘贴补全',
          patch,
        });
      } else if (hadExistingConflict) {
        skippedExistingCount += 1;
      }
    }
  }

  return {
    updates: [...updatesByItem.values()],
    skippedExistingCount,
    unmatchedNames,
    rejectedMessages,
  };
}

/** 构造严格通过 inventory-repository 与 validateInventoryArchive 校验的原子回填计划。 */
export function buildBackfillWritePlan(
  archive: InventoryArchive,
  updates: readonly BackfillUpdate[],
  sourceMeta: BackfillSourceMeta,
): InventoryWritePlan | null {
  const itemById = new Map(archive.items.map((item) => [item.inventoryItemId, item]));
  const compoundById = new Map(archive.compounds.map((compound) => [compound.compoundId, compound]));
  const bindingByItemId = new Map(archive.densityBindings.map((binding) => [binding.inventoryItemId, binding]));
  const existingDensityCompounds = new Set(archive.densityReferences.map((ref) => ref.compoundId));

  const addCompounds: Compound[] = [];
  const updatedCompoundMap = new Map<string, Compound>();
  const updateItems: InventoryItem[] = [];
  const addDensityReferences: DensityReference[] = [];
  const addDensityBindings: InventoryDensityBinding[] = [];

  for (const update of updates) {
    const item = itemById.get(update.inventoryItemId);
    if (!item) continue;
    const { patch } = update;

    let targetCompoundId = item.compoundId;

    if (targetCompoundId !== null) {
      const existing = updatedCompoundMap.get(targetCompoundId) ?? compoundById.get(targetCompoundId);
      if (existing) {
        const addedFields: CompoundDataField[] = [];
        let nextCas = existing.cas ?? null;
        let nextMw = existing.averageMolarMass ?? null;
        let nextFormula = existing.molecularFormula ?? null;

        if (nextCas === null && patch.cas && inspectCas(patch.cas) === 'valid') {
          nextCas = patch.cas;
          addedFields.push('cas');
        }
        if (nextMw === null && patch.mw !== undefined && Number.isFinite(patch.mw) && patch.mw > 0) {
          nextMw = { kind: 'average', unit: 'g/mol', value: patch.mw };
          addedFields.push('averageMolarMass');
        }
        if (nextFormula === null && patch.formula) {
          nextFormula = patch.formula;
          addedFields.push('molecularFormula');
        }

        if (addedFields.length > 0) {
          const [firstField, ...restFields] = addedFields;
          const nextVerification = existing.verificationStatus === 'external-verified' && sourceMeta.kind !== 'external-reference'
            ? 'unverified'
            : existing.verificationStatus;
          const candidate: Compound = {
            ...existing,
            cas: nextCas,
            averageMolarMass: nextMw,
            ...(nextFormula !== null ? { molecularFormula: nextFormula } : {}),
            verificationStatus: nextVerification,
            dataSources: [
              ...existing.dataSources,
              {
                sourceId: 'backfill:src:' + crypto.randomUUID(),
                kind: sourceMeta.kind,
                reference: sourceMeta.reference,
                fields: [firstField!, ...restFields],
              },
            ],
          };
          const checked = validateCompound(candidate);
          if (checked.status === 'success') {
            updatedCompoundMap.set(targetCompoundId, checked.compound);
          }
        }
      }
    } else if (patch.mw !== undefined || patch.cas !== undefined || patch.density !== undefined) {
      const preferredName = item.originalImportName?.trim() || update.name.trim() || '未命名试剂';
      const newCompoundId = 'backfill:compound:' + crypto.randomUUID();
      const fields: [CompoundDataField, ...CompoundDataField[]] = ['preferredName'];
      const validCas = patch.cas && inspectCas(patch.cas) === 'valid' ? patch.cas : null;
      const validMw = patch.mw !== undefined && Number.isFinite(patch.mw) && patch.mw > 0
        ? { kind: 'average' as const, unit: 'g/mol' as const, value: patch.mw }
        : null;
      if (validCas !== null) fields.push('cas');
      if (validMw !== null) fields.push('averageMolarMass');
      if (patch.formula) fields.push('molecularFormula');

      const checkedCompound = validateCompound({
        compoundId: newCompoundId,
        preferredName,
        nameZh: null,
        nameEn: null,
        aliases: [],
        cas: validCas,
        ...(patch.formula ? { molecularFormula: patch.formula } : {}),
        averageMolarMass: validMw,
        chemicalForm: { saltForm: null, hydrationState: null },
        verificationStatus: 'unverified',
        dataSources: [{
          sourceId: 'backfill:src:' + crypto.randomUUID(),
          kind: sourceMeta.kind,
          reference: sourceMeta.reference,
          fields,
        }],
      });
      if (checkedCompound.status === 'success') {
        const nextItemCandidate: InventoryItem = {
          ...item,
          compoundId: newCompoundId,
          dataSources: [
            ...item.dataSources,
            {
              sourceId: 'backfill:link:' + crypto.randomUUID(),
              kind: 'user-input',
              reference: sourceMeta.reference,
              fields: ['compoundId'],
            },
          ],
        };
        const knownIds = new Set([...compoundById.keys(), newCompoundId]);
        const checkedItem = validateInventoryItem(nextItemCandidate, knownIds);
        if (checkedItem.status === 'success') {
          addCompounds.push(checkedCompound.compound);
          updateItems.push(checkedItem.item);
          targetCompoundId = newCompoundId;
        }
      }
    }

    if (
      patch.density &&
      targetCompoundId !== null &&
      !bindingByItemId.has(item.inventoryItemId) &&
      !existingDensityCompounds.has(targetCompoundId)
    ) {
      const densityFields: [DensityReferenceField, ...DensityReferenceField[]] = ['value', 'compositionCondition'];
      if (patch.density.temperatureC !== null) densityFields.push('referenceTemperatureC');
      const densityId = 'backfill:density:' + crypto.randomUUID();
      const checkedDensity = validateDensityReference({
        id: densityId,
        compoundId: targetCompoundId,
        value: patch.density.value,
        unit: 'g/mL',
        referenceTemperatureC: patch.density.temperatureC,
        applicableTemperatureRangeC: null,
        compositionCondition: patch.density.condition,
        verificationStatus: 'unverified',
        notes: null,
        dataSources: [{
          sourceId: 'backfill:density-src:' + crypto.randomUUID(),
          kind: sourceMeta.kind,
          reference: patch.density.source,
          fields: densityFields,
        }],
      });
      if (checkedDensity.status === 'success') {
        addDensityReferences.push(checkedDensity.densityReference);
        addDensityBindings.push({
          inventoryItemId: item.inventoryItemId,
          referenceIds: [densityId],
          bottleDensity: null,
        });
        existingDensityCompounds.add(targetCompoundId);
      }
    }
  }

  const updateCompounds = [...updatedCompoundMap.values()];
  if (
    addCompounds.length === 0 &&
    updateCompounds.length === 0 &&
    updateItems.length === 0 &&
    addDensityReferences.length === 0 &&
    addDensityBindings.length === 0
  ) {
    return null;
  }

  return {
    expectedInventoryRevision: archive.inventoryRevision,
    ...(addCompounds.length ? { addCompounds } : {}),
    ...(updateCompounds.length ? { updateCompounds } : {}),
    ...(updateItems.length ? { updateItems } : {}),
    ...(addDensityReferences.length ? { addDensityReferences } : {}),
    ...(addDensityBindings.length ? { addDensityBindings } : {}),
  };
}

/** 通过现有库存仓储原子写入补全结果并广播修订号变更，严格遵守写门禁。 */
export async function applyBackfillUpdates(
  databaseName: string,
  writeBlock: () => string | null,
  updates: readonly BackfillUpdate[],
  sourceMeta: BackfillSourceMeta,
): Promise<{ readonly revision: number; readonly appliedCount: number }> {
  const block = writeBlock();
  if (block) throw new Error(block);
  const repo = createInventoryRepository(indexedDB, databaseName);
  const archive = await repo.readInventoryArchive();
  const plan = buildBackfillWritePlan(archive, updates, sourceMeta);
  if (!plan) return { revision: archive.inventoryRevision, appliedCount: 0 };
  const revision = await repo.writeInventory(plan);
  announceInventoryChange(databaseName, revision);
  return { revision, appliedCount: updates.length };
}
