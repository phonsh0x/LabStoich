import type { FieldMapping, ImportDecision, ImportField, ImportIssue, ImportPreview, ImportPreviewRow, InventorySnapshot, SheetSelection } from '../../import/preview-types';
import { importFields } from '../../import/preview-types';
import { checkFieldMapping, previewImport, recommendFieldMapping } from '../../import/preview';
import type { ImportCommitFailure, ImportCommitReceipt, ImportCommitRequest, ImportPreparationSummary, ImportResult } from '../../import/commit-types';
import type { CsvEncoding, ParsedSheet, ParsedWorkbook, WorkbookParseResult } from '../../import/types';
import { createInventoryRepository } from '../../storage/inventory-repository';
import { openImportAccess, workbenchDatabaseName } from './access';
import { confirmRowDecision, decisionLabel, renderImportFailure, renderImportReceipt, renderRowDecision } from './review-view';
import { escapeHtml, fieldLabel, formatBytes, locationOriginLabels, rowStatusLabels, severityLabels } from './field-labels';
import {
  analyzeQuickPreview,
  applyBackfillUpdates,
  buildAiBackfillPrompt,
  buildQuickMapping,
  inspectBatchMissing,
  batchLabel,
  reviewBatchWithCatalog,
  type CatalogReview,
  parseAiBackfillInput,
  pickBestHeaderRow,
  type AiBackfillParseResult,
  type BackfillUpdate,
  type BatchMissingReport,
  type QuickPreviewPlan,
} from './quick-import';

export interface ImportWizardOptions {
  readonly onClose?: (message: string | null) => void;
  readonly inventoryWriteBlock?: () => string | null;
}

type StepNumber = 1 | 2 | 3 | 4 | 5;
type WizardMode = 'quick' | 'detailed';
type ParseStatus = 'idle' | 'parsing' | 'ready' | 'failed' | 'cancelled';
type PreviewStatus = 'idle' | 'loading' | 'ready' | 'failed';
type FilterKind = 'all' | 'error' | 'warning' | 'review' | 'duplicate';

interface FileInfo {
  readonly name: string;
  readonly size: number;
  readonly extension: string;
}

interface SheetState {
  readonly sheet: ParsedSheet;
  selected: boolean;
  headerRow: number;
  firstDataRow: number;
  locationText: string;
  locationConfirmed: boolean;
  laboratoryId: string;
  mapping: FieldMapping;
  mappingTouched: boolean;
}

interface WizardState {
  step: StepNumber;
  parseStatus: ParseStatus;
  workbook: ParsedWorkbook | null;
  parseIssues: readonly ImportIssue[];
  fileInfo: FileInfo | null;
  parseNote: string | null;
  sheets: SheetState[];
  activeSheetId: string | null;
  showSamples: boolean;
  previewStatus: PreviewStatus;
  preview: ImportPreview | null;
  previewIssues: readonly ImportIssue[];
  filter: FilterKind;
  page: number;
  openRowKey: string | null;
  notice: string | null;
  footNote: string | null;
}

const STEPS: readonly { readonly title: string; readonly hint: string }[] = [
  { title: '选择文件', hint: '解析 XLSX / CSV' },
  { title: '选择工作表', hint: '逐表确认表头' },
  { title: '字段映射', hint: '对齐 LabStoich 字段' },
  { title: '预览与校验', hint: '逐条核对异常' },
  { title: '确认统计', hint: '核对后提交' },
];

const QUICK_STEPS: readonly { readonly title: string; readonly hint: string }[] = [
  { title: '选择文件并导入', hint: '自动识别 · 一屏确认' },
  { title: '缺失体检与补全', hint: '内置库 / AI 离线补全' },
];

const PAGE_SIZE = 50;

const SUPPORTED_EXTENSIONS = ['.xlsx', '.csv'];

function displayValue(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === '') return '—';
  return escapeHtml(String(value));
}

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index < 0 ? '' : name.slice(index).toLowerCase();
}

function defaultMapping(sheet: ParsedSheet, headerRow: number): FieldMapping {
  const recommendation = recommendFieldMapping(sheet, [headerRow]);
  const { columns } = recommendation;
  return { sheetId: sheet.sheetId, columns, averageMolarMassUnit: null, purityKind: 'unknown', purityScale: null, densityUnit: null };
}

function maxRowOf(sheet: ParsedSheet): number {
  return Math.max(sheet.rows.at(-1)?.rowNumber ?? 0, 1);
}

function headerExists(sheet: ParsedSheet, headerRow: number): boolean {
  return sheet.rows.some(row => row.rowNumber === headerRow);
}

function cellText(text: string | number | null): string {
  if (text === null) return '—';
  return String(text);
}

interface MappingProblem {
  readonly code: 'invalid-mapping' | 'source-column-conflict' | 'target-field-conflict';
  readonly columnIndex: number | null;
  readonly target: ImportField | null;
}

function mappingProblemText(problem: MappingProblem): string {
  if (problem.code === 'source-column-conflict') return `第 ${problem.columnIndex ?? '—'} 列被重复映射。`;
  if (problem.code === 'target-field-conflict') return `目标字段「${fieldLabel(problem.target ?? 'name')}」被多个源列占用。`;
  return `第 ${problem.columnIndex ?? '—'} 列的映射无效。`;
}

function evidenceValue(row: ImportPreviewRow, target: ImportField): string {
  const evidence = row.fields.find(field => field.target === target);
  if (!evidence) return '—';
  const value = evidence.value;
  return value === null ? '—' : String(value);
}

function rowIssueSummary(row: ImportPreviewRow): string {
  if (row.issues.length === 0) return '—';
  const errors = row.issues.filter(issue => issue.severity === 'error').length;
  return errors > 0 ? `${errors} 处错误 · 共 ${row.issues.length} 条` : `${row.issues.length} 条`;
}

export function mountImportWizard(options: ImportWizardOptions = {}): void {
  const root = document.getElementById('import-root');
  if (!root) return;

  let parseRequest = 0;
  let previewRequest = 0;
  let abortController: AbortController | null = null;
  let previousFocus: HTMLElement | null = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const access = openImportAccess(options.inventoryWriteBlock);
  const stock = access.isolated ? '测试库存' : '库存';
  const decisions = new Map<string, ImportDecision>();
  let snapshot: InventorySnapshot | null = null;
  let previewRows = new Map<string, ImportPreviewRow>();
  let knownLaboratoryIds: readonly string[] = [];
  let prepared: ImportCommitRequest | null = null;
  let reviewed: ImportPreparationSummary | null = null;
  let outcome: ImportCommitReceipt | null = null;
  let commitError: ImportCommitFailure | null = null;
  let busy = false;
  let closed = false;
  let writeStarted = false;
  let csvEncoding: CsvEncoding = 'utf-8';
  let lastFile: File | null = null;
  let revisionReadInProgress = false;
  let visibleRows: readonly string[] = [];

  // 极速导入默认模式与导后缺失体检状态
  let mode: WizardMode = 'quick';
  let quickPlan: QuickPreviewPlan | null = null;
  let quickSkipDuplicates = true;
  let quickMappingOpen = false;
  let quickHealth: BatchMissingReport | null = null;
  let quickHealthLoading = false;
  let quickHealthNotice: string | null = null;
  let quickCatalogMatches: CatalogReview | null = null;
  let quickCatalogLoading = false;
  let quickAiPasteText = '';
  let quickAiParsed: AiBackfillParseResult | null = null;
  let quickCopyStatus: string | null = null;

  const state: WizardState = {
    step: 1,
    parseStatus: 'idle',
    workbook: null,
    parseIssues: [],
    fileInfo: null,
    parseNote: null,
    sheets: [],
    activeSheetId: null,
    showSamples: false,
    previewStatus: 'idle',
    preview: null,
    previewIssues: [],
    filter: 'all',
    page: 1,
    openRowKey: null,
    notice: null,
    footNote: null,
  };

  const writeBlockText = access.writeBlock();
  const modeBadgeHtml = writeBlockText
    ? '<span class="badge badge--warn">只读预览</span>'
    : access.isolated
      ? '<span class="badge badge--tip">隔离测试库</span>'
      : '<span class="badge badge--ok">可写入本地库</span>';
  const noticeTone = writeBlockText ? 'warn' : access.isolated ? 'tip' : 'ok';

  root.innerHTML = `
    <div class="wizard-backdrop">
      <section class="wizard" role="dialog" aria-modal="true" aria-labelledby="wizard-title">
        <header class="wizard-head">
          <div class="wizard-head-main">
            <div class="wizard-head-row">
              <h2 id="wizard-title" class="wizard-title">导入试剂库存</h2>
              ${modeBadgeHtml}
            </div>
            <p class="wizard-sub" id="wizard-subtitle">选择 .xlsx 或 .csv 文件，自动识别字段并一键导入，完成后自动体检并离线补全缺失物性。</p>
          </div>
          <div class="wizard-head-actions">
            <button type="button" class="btn btn--small btn--ghost wizard-mode-switch" id="wizard-mode-switch" data-action="switch-detailed">切换逐条核对模式</button>
            <button type="button" class="btn btn--small btn--ghost btn--icon wizard-close" data-action="close" aria-label="关闭导入向导" title="关闭（Esc）">
              <svg class="icon" aria-hidden="true"><use href="#i-x" /></svg>
            </button>
          </div>
        </header>
        <p class="wizard-demo-notice" data-tone="${noticeTone}">${escapeHtml(writeBlockText ?? (access.isolated
          ? '隔离验收模式 · 提交只写入专用测试数据库。'
          : '提交将更新本机库存。请先核对库存位置、重复候选和待提交计划。'))}</p>
        <ol id="wizard-stepper" class="stepper" aria-label="导入步骤"></ol>
        <div class="wizard-body" id="wizard-body"></div>
        <footer class="wizard-foot">
          <p class="wizard-foot-note" id="wizard-footnote"></p>
          <div class="wizard-actions">
            <button type="button" class="btn btn--small btn--ghost" data-action="cancel">取消导入</button>
            <button type="button" class="btn btn--small" data-action="prev">上一步</button>
            <button type="button" class="btn btn--small btn--primary" id="wizard-primary-btn" data-action="next">下一步</button>
          </div>
        </footer>
      </section>
    </div>`;

  const backdropEl = root.querySelector<HTMLElement>('.wizard-backdrop');
  const dialogCandidate = root.querySelector<HTMLElement>('.wizard');
  const bodyEl = root.querySelector<HTMLElement>('#wizard-body');
  const stepperEl = root.querySelector<HTMLElement>('#wizard-stepper');
  const footNoteEl = root.querySelector<HTMLElement>('#wizard-footnote');
  const subtitleEl = root.querySelector<HTMLElement>('#wizard-subtitle');
  const modeSwitchEl = root.querySelector<HTMLButtonElement>('#wizard-mode-switch');
  if (!backdropEl || !dialogCandidate || !bodyEl || !stepperEl || !footNoteEl) {
    root.innerHTML = '';
    return;
  }
  const dialogEl: HTMLElement = dialogCandidate;
  const workbench = document.querySelector<HTMLElement>('.app-shell');
  const previousInert = workbench?.inert ?? false;
  if (workbench) workbench.inert = true;

  const close = (): void => {
    closed = true;
    parseRequest++;
    previewRequest++;
    abortController?.abort();
    window.clearInterval(revisionTimer);
    stopWatchingInventory();
    window.removeEventListener('focus', checkRevision);
    document.removeEventListener('visibilitychange', checkRevision);
    root.innerHTML = '';
    if (workbench) workbench.inert = previousInert;
    previousFocus?.focus();
    previousFocus = null;
    options.onClose?.(outcome ? '已取得' + stock + '提交回执。'
      : writeStarted ? '导入向导已关闭。请重新打开并查询原请求回执，以确认提交结果。'
        : '已关闭导入向导，未提交库存。');
  };

  const selectedSheets = (): SheetState[] => state.sheets.filter(sheet => sheet.selected);

  const sheetFallbackName = (): string => (state.workbook?.format === 'csv' ? 'CSV 数据' : '未命名工作表');

  const sheetDisplayName = (sheet: ParsedSheet): string =>
    sheet.sheetName?.trim() || (state.workbook?.format === 'csv' ? 'CSV 数据' : '未命名工作表');

  const invalidatePreview = (): void => {
    previewRequest += 1;
    state.preview = null;
    state.previewIssues = [];
    state.previewStatus = 'idle';
    snapshot = null;
    previewRows = new Map();
    decisions.clear();
    reviewed = null;
    prepared = null;
    commitError = null;
    quickPlan = null;
    state.page = 1;
    state.openRowKey = null;
  };

  const buildSelections = (): SheetSelection[] => selectedSheets().map(item => ({
    sessionId: state.workbook?.sessionId ?? '',
    sheetId: item.sheet.sheetId,
    headerRow: item.headerRow,
    firstDataRow: item.firstDataRow,
    lastDataRow: null,
    laboratoryId: item.laboratoryId.trim() || null,
    confirmedLocation: item.locationConfirmed && item.locationText.trim()
      ? { rawText: item.locationText.trim(), room: null, storage: null }
      : null,
  }));

  const buildMappings = (): FieldMapping[] => selectedSheets().map(item => item.mapping);

  const selectionProblem = (): string | null => {
    const chosen = selectedSheets();
    if (chosen.length === 0) return '请至少选择一个工作表才能继续。';
    for (const item of chosen) {
      const { sheet, headerRow, firstDataRow } = item;
      if (!Number.isInteger(headerRow) || headerRow < 1) return `「${sheetDisplayName(sheet)}」的表头行必须是正整数。`;
      if (headerRow > maxRowOf(sheet) || !headerExists(sheet, headerRow)) return `「${sheetDisplayName(sheet)}」的第 ${headerRow} 行没有数据，无法作为表头。`;
      if (item.locationText.trim() && !item.locationConfirmed) return '请确认已填写的位置，或清空位置以保留未知。';
      if (!Number.isInteger(firstDataRow) || firstDataRow <= headerRow) return `「${sheetDisplayName(sheet)}」的数据起始行必须大于表头行 ${headerRow}。`;
    }
    return null;
  };

  const mappingConflict = (): string | null => {
    const chosen = selectedSheets();
    if (chosen.length === 0) return null;
    for (const item of chosen) {
      const problems = checkFieldMapping(item.mapping);
      if (problems.length > 0) return `「${sheetDisplayName(item.sheet)}」的映射存在 ${problems.length} 处问题，请先处理。`;
      const hasName = item.mapping.columns.some(column => ['name', 'nameZh', 'nameEn'].includes(column.target));
      if (!hasName) return `「${sheetDisplayName(item.sheet)}」尚未映射「试剂名称」，无法生成预览。`;
    }
    return null;
  };

  const canAdvance = (): string | null => {
    if (busy) return '正在核对或提交，请稍候。';
    if (outcome) return null;
    if (state.step === 1) {
      if (state.parseStatus === 'parsing') return '文件仍在解析中，请稍候。';
      if (state.parseStatus !== 'ready' || !state.workbook) return '请先选择一个可解析的 .xlsx 或 .csv 文件。';
      return null;
    }
    if (state.step === 2) return selectionProblem();
    if (state.step === 3) return mappingConflict();
    if (state.step === 4) {
      if (state.previewStatus === 'loading') return '预览仍在生成中，请稍候。';
      if (state.previewStatus !== 'ready' || !state.preview) return '预览尚未生成或已失效，请重新生成。';
      if (decisions.size !== state.preview.rows.length) return '请为每条记录选择处理决定。';
      return null;
    }
    return null;
  };

  const renderHeaderMode = (): void => {
    if (subtitleEl) {
      subtitleEl.textContent = mode === 'quick'
        ? '选择 .xlsx 或 .csv 文件，自动识别字段并一键导入，完成后自动体检并离线补全缺失物性。'
        : '选择 .xlsx 或 .csv 文件，逐表确认字段映射，核对库存比对结果与每行处理决定。';
    }
    if (modeSwitchEl) {
      modeSwitchEl.hidden = outcome !== null;
      modeSwitchEl.disabled = busy;
      modeSwitchEl.dataset.action = mode === 'quick' ? 'switch-detailed' : 'switch-quick';
      modeSwitchEl.textContent = mode === 'quick' ? '切换逐条核对模式' : '返回极速导入';
    }
  };

  const renderStepper = (): void => {
    renderHeaderMode();
    if (mode === 'quick') {
      const currentQuick = outcome ? 2 : 1;
      stepperEl.classList.add('stepper--quick');
      stepperEl.innerHTML = QUICK_STEPS.map((step, index) => {
        const number = index + 1;
        const status = number === currentQuick ? 'step--current' : number < currentQuick ? 'step--done' : '';
        return `<li class="step ${status}"${number === currentQuick ? ' aria-current="step"' : ''}>
          <span class="step-btn"><span class="step-index">${number}</span>
          <span class="step-text"><span class="step-name">${escapeHtml(step.title)}</span><span class="step-hint">${escapeHtml(step.hint)}</span></span></span>
        </li>`;
      }).join('');
      return;
    }
    stepperEl.classList.remove('stepper--quick');
    stepperEl.innerHTML = STEPS.map((step, index) => {
      const number = index + 1;
      const status = number === state.step ? 'step--current' : number < state.step ? 'step--done' : '';
      return `<li class="step ${status}"${number === state.step ? ' aria-current="step"' : ''}>
        <span class="step-btn"><span class="step-index">${number}</span>
        <span class="step-text"><span class="step-name">${escapeHtml(step.title)}</span><span class="step-hint">${escapeHtml(step.hint)}</span></span></span>
      </li>`;
    }).join('');
  };

  const renderFoot = (): void => {
    footNoteEl.textContent = state.footNote ?? '';
    const cancel = dialogEl.querySelector<HTMLButtonElement>('[data-action="cancel"]');
    const prev = dialogEl.querySelector<HTMLButtonElement>('[data-action="prev"]');
    const next = dialogEl.querySelector<HTMLButtonElement>('#wizard-primary-btn');

    if (mode === 'quick') {
      if (cancel) cancel.hidden = outcome !== null;
      if (prev) prev.hidden = true;
      if (next) {
        if (outcome) {
          next.dataset.action = 'quick-done';
          next.textContent = '完成并关闭';
          next.disabled = busy;
        } else {
          next.dataset.action = 'quick-commit';
          const block = access.writeBlock();
          next.textContent = busy
            ? '正在导入…'
            : block
              ? '当前页面仅可预览'
              : '确认导入本地库';
          next.disabled = busy || !access.canWrite || !quickPlan || quickPlan.importableCount === 0;
        }
      }
      return;
    }

    const nextLabel = outcome || state.step === 5 ? '关闭' : state.step === 4 ? '核对并准备提交' : '下一步';
    if (cancel) {
      cancel.hidden = outcome !== null;
    }
    if (prev) {
      prev.hidden = state.step === 1 || outcome !== null;
      prev.disabled = state.step === 1 || busy;
      prev.textContent = '上一步';
    }
    if (next) {
      next.dataset.action = 'next';
      next.textContent = nextLabel;
      next.disabled = busy || (state.step !== 5 && canAdvance() !== null);
    }
  };

  const renderFileStep = (): string => {
    const info = state.fileInfo;
    const statusClass = state.parseStatus === 'parsing' ? 'file-status--busy'
      : state.parseStatus === 'ready' ? 'file-status--ok'
        : state.parseStatus === 'failed' || state.parseStatus === 'cancelled' ? 'file-status--error' : '';
    const statusText = state.parseStatus === 'idle' ? '尚未选择文件'
      : state.parseStatus === 'parsing' ? '正在解析…'
        : state.parseStatus === 'ready' ? `解析完成${state.parseIssues.some(issue => issue.severity === 'warning') ? '（有警告）' : ''}`
          : state.parseStatus === 'cancelled' ? '已取消解析'
            : '解析失败';
    const uniqueIssues = Array.from(new Map(state.parseIssues.map(issue => [`${issue.severity}:${issue.code}:${issue.message}`, issue])).values());
    const issues = uniqueIssues.length > 0
      ? `<ul class="parse-issues">${uniqueIssues.map(issue =>
        `<li><strong>${escapeHtml(severityLabels[issue.severity])}</strong> ${escapeHtml(issue.code)}：${escapeHtml(issue.message)}</li>`).join('')}</ul>`
      : '';
    const card = info
      ? `<div class="file-card ${state.parseStatus === 'failed' ? 'file-card--error' : ''}">
          <span class="file-icon" aria-hidden="true">${escapeHtml(info.extension.replace('.', '').toUpperCase())}</span>
          <div class="file-meta">
            <p class="file-name">${escapeHtml(info.name)}</p>
            <p class="file-note">${formatBytes(info.size)} · ${escapeHtml(info.extension)}${state.workbook ? ` · ${state.workbook.sheets.length} 个工作表` : ''}</p>
          </div>
          <span class="file-status ${statusClass}">${escapeHtml(statusText)}</span>
        </div>`
      : `<p class="wizard-empty">尚未选择文件。</p>`;
    const actions = state.parseStatus === 'parsing'
      ? '<button type="button" class="btn btn--small" data-action="cancel-parse">取消解析</button>'
      : '<button type="button" class="btn btn--small btn--primary" data-action="pick-file"><svg class="icon" aria-hidden="true"><use href="#i-upload" /></svg><span>选择本地文件</span></button>';
    return `<div class="wizard-step">
      <div class="step-head-bar">
        <h3 class="step-title" tabindex="-1">选择库存文件</h3>
        <p class="step-desc">支持 .xlsx 与 .csv，全程仅在本机浏览器离线解析，不上传任何服务器。</p>
      </div>
      <div class="wiz-file-layout">
        <div class="wiz-card">
          <div class="dropzone" data-dropzone>
            <span class="dropzone-icon" aria-hidden="true"><svg class="icon" aria-hidden="true"><use href="#i-upload" /></svg></span>
            <p class="dropzone-title">拖入文件至此，或点击选择本地表格</p>
            <p class="dropzone-note">支持 .xlsx 与 .csv（上限 20 MiB）；.xls 旧格式尚未支持。</p>
            ${actions}
          </div>
          ${card}
        </div>
        <div class="wiz-card">
          <p class="wiz-card-title">解析设置与回执恢复</p>
          <label class="field-inline"><span>CSV 编码</span>
            <select class="select select--small" data-encoding ${state.parseStatus === 'parsing' ? 'disabled' : ''}>
              ${[['utf-8', 'UTF-8 / BOM'], ['gb18030', 'GB18030'], ['gbk', 'GBK']].map(([value, label]) =>
                `<option value="${value}" ${csvEncoding === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <p class="wizard-hint">如 CSV 含中文且在 UTF-8 下出现解码错误，可切换为 GB18030 或 GBK 自动重解析。</p>
          ${access.latestReceiptKey() ? '<button type="button" class="btn btn--small" data-action="recover-receipt">查询最近提交回执</button>' : ''}
        </div>
      </div>
      ${commitError ? renderImportFailure(commitError) : ''}
      ${state.notice ? `<p class="wizard-notice" role="status">${escapeHtml(state.notice)}</p>` : ''}
      ${state.parseNote ? `<p class="wizard-notice">${escapeHtml(state.parseNote)}</p>` : ''}
      ${issues}
      <input id="wizard-file" type="file" accept=".xlsx,.csv" hidden>
    </div>`;
  };

  const renderSheetStep = (): string => {
    if (!state.workbook) return '<p class="wizard-empty">尚未解析文件。</p>';
    const rows = state.sheets.map(item => {
      const sheet = item.sheet;
      const suggestions = sheet.headerCandidates.length > 0 ? sheet.headerCandidates.join(' / ') : '未识别';
      const hidden = sheet.visibility === 'visible' ? '' : `<span class="sheet-flag">${sheet.visibility === 'hidden' ? '隐藏' : '深度隐藏'}</span>`;
      return `<tr>
        <td class="td--check"><input type="checkbox" data-sheet="${escapeHtml(sheet.sheetId)}" ${item.selected ? 'checked' : ''} aria-label="选择工作表 ${escapeHtml(sheetDisplayName(sheet))}"></td>
        <td>${escapeHtml(sheetDisplayName(sheet))} ${hidden}</td>
        <td class="td--num">${sheet.rowCount}</td>
        <td>${escapeHtml(suggestions)}</td>
        <td class="td--num"><input class="cell-input cell-input--num" type="number" min="1" max="${maxRowOf(sheet)}" value="${item.headerRow}" data-header="${escapeHtml(sheet.sheetId)}" aria-label="「${escapeHtml(sheetDisplayName(sheet))}」的表头行号"></td>
        <td class="td--num"><input class="cell-input cell-input--num" type="number" min="${item.headerRow + 1}" max="${maxRowOf(sheet)}" value="${item.firstDataRow}" data-first-row="${escapeHtml(sheet.sheetId)}" aria-label="「${escapeHtml(sheetDisplayName(sheet))}」的数据起始行"></td>
        <td><input class="cell-input cell-input--text" type="text" value="${escapeHtml(item.locationText)}" placeholder="未确认…" maxlength="512" data-location="${escapeHtml(sheet.sheetId)}" aria-label="「${escapeHtml(sheetDisplayName(sheet))}」的库存位置建议"></td>
        <td><label class="field-inline"><input type="checkbox" data-confirm-location="${escapeHtml(sheet.sheetId)}"
          ${item.locationConfirmed ? 'checked' : ''}>确认位置</label></td>
        <td><input class="cell-input cell-input--text" type="text" list="import-laboratories" maxlength="512"
          data-laboratory="${escapeHtml(sheet.sheetId)}" value="${escapeHtml(item.laboratoryId)}" aria-label="「${escapeHtml(sheetDisplayName(sheet))}」的实验室标识"></td>
        <td><button type="button" class="btn btn--small" data-use-sheet-name="${escapeHtml(sheet.sheetId)}">用表名填充</button></td>
      </tr>`;
    }).join('');
    return `<div class="wizard-step">
      <div class="step-head-bar">
        <h3 class="step-title" tabindex="-1">选择要导入的工作表</h3>
        <span class="preview-progress-pill">已选择 ${selectedSheets().length} 个工作表 · 共 ${selectedSheets().reduce((total, item) => total + item.sheet.rowCount, 0)} 行原始记录</span>
      </div>
      <p class="step-desc">工作表名称不会自动成为库存位置。位置建议可手动填写或点击「用表名填充」，最终仍以勾选「确认位置」为准。</p>
      <div class="table-scroll">
        <table class="data-table">
          <thead><tr><th class="td--check"></th><th>工作表</th><th class="td--num">记录数</th><th>表头候选</th><th class="td--num">表头行</th><th class="td--num">数据起始行</th><th>位置建议</th><th>确认</th><th>实验室标识</th><th>快捷填充</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
      <datalist id="import-laboratories">${knownLaboratoryIds.map(id => `<option value="${escapeHtml(id)}"></option>`).join('')}</datalist>
      <p class="wizard-hint">实验室标识用于核对现有库存瓶；不同工作表各自独立维护表头与字段映射，不会按列序号自动拼接。</p>
    </div>`;
  };

  const renderMappingStep = (): string => {
    const chosen = selectedSheets();
    if (chosen.length === 0) return '<p class="wizard-empty">尚未选择工作表。</p>';
    const active = chosen.find(item => item.sheet.sheetId === state.activeSheetId) ?? chosen[0];
    if (!active) return '<p class="wizard-empty">尚未选择工作表。</p>';
    state.activeSheetId = active.sheet.sheetId;
    const tabs = chosen.map(item =>
      `<button type="button" class="chip ${item.sheet.sheetId === active.sheet.sheetId ? 'chip--active' : ''}" data-sheet-tab="${escapeHtml(item.sheet.sheetId)}">${escapeHtml(sheetDisplayName(item.sheet))} <span class="chip-count">${item.mapping.columns.length}</span></button>`).join('');

    const headerCells = new Map<number, string | null>();
    for (const row of active.sheet.rows) {
      if (row.rowNumber !== active.headerRow) continue;
      for (const cell of row.cells) headerCells.set(cell.columnIndex, cell.displayText);
    }
    const dataCells = new Map<number, string | null>();
    for (const row of active.sheet.rows) {
      if (row.rowNumber < active.firstDataRow) continue;
      for (const cell of row.cells) if (!dataCells.has(cell.columnIndex)) dataCells.set(cell.columnIndex, cell.displayText);
      if (dataCells.size > 0) break;
    }
    const columns = [...headerCells.keys()].sort((left, right) => left - right);
    const mappedByColumn = new Map(active.mapping.columns.map(column => [column.columnIndex, column.target]));
    const usedTargets = new Set(active.mapping.columns.map(column => column.target));
    const problems = checkFieldMapping(active.mapping);

    const rowsHtml = columns.map(column => {
      const target = mappedByColumn.get(column);
      const options = ['<option value="">— 未映射 —</option>', ...importFields.map(field =>
        `<option value="${field}" ${field === target ? 'selected' : ''}>${escapeHtml(fieldLabel(field))}</option>`)].join('');
      const stateLabel = target ? '已映射' : '未映射';
      const conflict = target !== undefined
        && problems.some(problem => problem.code === 'target-field-conflict' && problem.target === target);
      return `<tr>
        <td class="td--num">${column}</td>
        <td>${escapeHtml(headerCells.get(column) ?? `第 ${column} 列`)}</td>
        <td><span class="field-sample" title="${escapeHtml(dataCells.get(column) ?? '—')}">${escapeHtml(dataCells.get(column) ?? '—')}</span></td>
        <td><select class="select select--cell" data-map="${escapeHtml(active.sheet.sheetId)}:${column}">${options}</select></td>
        <td><span class="badge ${target ? (conflict ? 'badge--error' : 'badge--ok') : 'badge--neutral'}">${conflict ? '映射冲突' : stateLabel}</span></td>
      </tr>`;
    }).join('');

    const sampleHtml = state.showSamples ? `<div class="table-scroll table-scroll--tall">
      <table class="data-table"><thead><tr>${columns.map(column => `<th>第 ${column} 列</th>`).join('')}</tr></thead>
      <tbody>${active.sheet.rows
        .filter(row => row.rowNumber <= active.firstDataRow + 2)
        .map(row => `<tr>${columns.map(column => {
          const cell = row.cells.find(item => item.columnIndex === column);
          return `<td>${escapeHtml(cell ? cell.displayText : '')}</td>`;
        }).join('')}</tr>`).join('')}</tbody></table></div>`
      : '';

    const conflictHtml = problems.length > 0
      ? `<ul class="parse-issues">${problems.map(problem => `<li><strong>映射冲突</strong> ${escapeHtml(mappingProblemText(problem))}</li>`).join('')}</ul>`
      : '';
    const unmapped = columns.filter(column => !mappedByColumn.has(column));
    return `<div class="wizard-step">
      <div class="step-head-bar">
        <h3 class="step-title" tabindex="-1">字段映射</h3>
        <p class="step-desc">自动推荐仅按表头文字推测，请逐表核对；映射以工作表为单位保存，切换标签不会丢失。</p>
      </div>
      <div class="chip-row">${tabs}</div>
      ${conflictHtml}
      <div class="wiz-map-layout">
        <div class="wiz-map-main">
          <div class="mapping-actions">
            <span class="wizard-hint">已映射 ${active.mapping.columns.length} / ${columns.length} 列${unmapped.length > 0 ? `，未映射 ${unmapped.length} 列` : ''}${usedTargets.size !== active.mapping.columns.length ? '（存在重复目标字段）' : ''}</span>
            <div class="mapping-actions-btns">
              <button type="button" class="btn btn--small" data-action="restore-mapping">恢复推荐</button>
              <button type="button" class="btn btn--small btn--ghost" data-action="clear-mapping">清空映射</button>
              <button type="button" class="btn btn--small btn--ghost" data-action="toggle-samples" aria-expanded="${state.showSamples}">${state.showSamples ? '收起原始数据' : '查看原始数据示例'}</button>
            </div>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th class="td--num">列号</th><th>原始列名</th><th>原始数据示例</th><th>目标字段</th><th>映射状态</th></tr></thead>
              <tbody>${rowsHtml}</tbody>
            </table>
          </div>
          ${sampleHtml}
        </div>
        <aside class="mapping-options" aria-label="纯度与单位口径确认">
          <p class="wiz-card-title">口径与单位确认（当前工作表）</p>
          <label class="field-stack"><span>纯度口径</span>
            <select class="select" data-purity-kind="${escapeHtml(active.sheet.sheetId)}">
              ${[['unknown', '未确定'], ['mass-percent', '质量百分比'], ['hplc-area-percent', 'HPLC 面积百分比'], ['assay-percent', '含量百分比']]
                .map(([value, label]) => `<option value="${value}" ${active.mapping.purityKind === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <label class="field-stack"><span>无百分号时的纯度数值口径</span>
            <select class="select" data-purity-scale="${escapeHtml(active.sheet.sheetId)}">
              ${[['', '未确定'], ['percent', '百分数（95）'], ['fraction', '小数比例（0.95）']].map(([value, label]) =>
                `<option value="${value}" ${(active.mapping.purityScale ?? '') === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          <label class="field-inline"><input type="checkbox" data-mw-unit="${escapeHtml(active.sheet.sheetId)}" ${active.mapping.averageMolarMassUnit ? 'checked' : ''}><span>确认无单位 MW 使用 g/mol</span></label>
          <label class="field-inline"><input type="checkbox" data-density-unit="${escapeHtml(active.sheet.sheetId)}" ${active.mapping.densityUnit ? 'checked' : ''}><span>确认无单位密度使用 g/mL</span></label>
          <p class="wizard-hint">HPLC 面积纯度不等于质量纯度；此处仅声明口径，不改变原始数值。</p>
        </aside>
      </div>
    </div>`;
  };

  const renderPreviewStep = (): string => {
    if (state.previewStatus === 'loading') return '<h3 class="step-title" tabindex="-1">预览与校验</h3><p class="wizard-empty">正在生成预览…</p>';
    if (state.previewStatus === 'failed') {
      return `<h3 class="step-title" tabindex="-1">预览与校验</h3><p class="wizard-notice">预览生成失败。</p>
        <ul class="parse-issues">${state.previewIssues.map(issue => `<li><strong>${escapeHtml(severityLabels[issue.severity])}</strong> ${escapeHtml(issue.message)}</li>`).join('')}</ul>
        <button type="button" class="btn" data-action="refresh-preview">重新生成预览</button>`;
    }
    const preview = state.preview;
    if (!preview) return `<h3 class="step-title" tabindex="-1">预览与校验</h3>
      <p class="wizard-notice" role="status">${escapeHtml(state.notice ?? '尚未生成预览。')}</p>
      <button type="button" class="btn" data-action="refresh-preview">重新生成预览</button>`;
    const counts = {
      all: preview.rows.length,
      error: preview.rows.filter(row => row.status === 'blocked').length,
      warning: preview.rows.filter(row => row.status === 'warning').length,
      review: preview.rows.filter(row => row.status === 'review').length,
      duplicate: preview.rows.filter(row => row.duplicateMatches.length > 0).length,
    };
    const filters: readonly [FilterKind, string][] = [
      ['all', '全部'], ['error', '被阻止'], ['warning', '状态警告'], ['review', '待复核'], ['duplicate', '重复候选'],
    ];
    const filtered = preview.rows.filter(row => {
      if (state.filter === 'all') return true;
      if (state.filter === 'duplicate') return row.duplicateMatches.length > 0;
      if (state.filter === 'error') return row.status === 'blocked';
      if (state.filter === 'warning') return row.status === 'warning';
      return row.status === 'review';
    });
    const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    const page = Math.min(state.page, pageCount);
    state.page = page;
    const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    visibleRows = visible.map(row => row.rowKey);
    const compounds = new Map((snapshot?.compounds ?? []).map(compound => [compound.compoundId, compound]));
    const chips = filters.map(([kind, label]) =>
      `<button type="button" class="chip ${state.filter === kind ? 'chip--active' : ''}" data-filter="${kind}">${label} <span class="chip-count">${counts[kind]}</span></button>`).join('');

    const rowsHtml = visible.map(row => {
      const open = state.openRowKey === row.rowKey;
      const location = row.locations[0];
      const locationText = location ? `${location.location.rawText ?? location.location.room ?? location.location.storage ?? '—'}（${locationOriginLabels[location.origin]}）` : '—';
      const external = row.duplicateMatches.filter(match => match.kind === 'existing').length;
      const internal = row.duplicateMatches.length - external;
      const duplicate = [external ? '与现有库存疑似重复 ' + external : '', internal ? '批内疑似重复 ' + internal : ''].filter(Boolean).join(' · ') || '—';
      const decision = decisions.get(row.rowKey);
      const cells = `<tr class="preview-row preview-row--${row.status}${decision ? ' preview-row--decided' : ''}">
        <td><span class="badge badge--${row.status === 'ready' ? 'ok' : row.status === 'warning' ? 'warn' : row.status === 'review' ? 'tip' : 'error'}">${rowStatusLabels[row.status]}</span></td>
        <td>${displayValue(row.itemCandidate?.originalImportName ?? evidenceValue(row, 'name'))}</td>
        <td class="td--mono">${displayValue(evidenceValue(row, 'cas'))}</td>
        <td class="td--num">${displayValue(evidenceValue(row, 'averageMolarMass'))}</td>
        <td>${escapeHtml(locationText)}</td>
        <td class="td--nowrap">${escapeHtml(row.source.sheetName?.trim() || sheetFallbackName())} · 第 ${row.source.rowNumber ?? '—'} 行</td>
        <td>${escapeHtml(duplicate)}</td>
        <td><button type="button" class="btn btn--small" data-expand="${escapeHtml(row.rowKey)}" aria-expanded="${open}">${rowIssueSummary(row)}</button></td>
        <td><span class="decision-pill" title="${escapeHtml(decisionLabel(decision, compounds))}">${escapeHtml(decisionLabel(decision, compounds))}</span></td>
      </tr>`;
      if (!open) return cells;
      const issues = row.issues.length === 0
        ? '<p class="wizard-hint">该行没有校验问题。</p>'
        : `<ul class="issue-list">${row.issues.map(issue => {
          const evidence = row.fields.find(field => field.columnIndex === issue.columnIndex);
          const raw = evidence ? cellText(evidence.raw === null ? null : String(evidence.raw)) : '—';
          const normalized = evidence ? (evidence.value === null ? '—' : String(evidence.value)) : '—';
          const rawText = raw === '' || raw === '—' ? '（空）' : raw;
          const normalizedText = normalized === '' || normalized === '—' ? '（空）' : normalized;
          return `<li class="issue-item issue-item--${issue.severity}">
            <p class="issue-head"><span class="badge badge--${issue.severity === 'error' ? 'error' : issue.severity === 'warning' ? 'warn' : issue.severity === 'review' ? 'tip' : 'neutral'}">${severityLabels[issue.severity]}</span> ${escapeHtml(issue.message)}</p>
            <p class="issue-meta">${escapeHtml(row.source.fileName)} · ${escapeHtml(row.source.sheetName?.trim() || sheetFallbackName())} · 源第 ${row.source.rowNumber ?? '—'} 行${issue.columnIndex === null ? '' : ` · 第 ${issue.columnIndex} 列`}${issue.fieldPath ? ` · ${escapeHtml(issue.fieldPath)}` : ''}</p>
            <p class="issue-meta">原值：${escapeHtml(rawText)} · 规范值：${escapeHtml(normalizedText)} · 代码：${escapeHtml(issue.code)}</p>
          </li>`;
        }).join('')}</ul>`;
      const locations = row.locations.map(location => `<li>${escapeHtml(locationOriginLabels[location.origin])}：
        ${escapeHtml([location.location.rawText, location.location.room, location.location.storage].filter(Boolean).join(' / '))}</li>`).join('');
      const evidence = row.fields.map(field => `<li>第 ${field.columnIndex} 列 · ${escapeHtml(fieldLabel(field.target))} ·
        原值 ${displayValue(field.raw === null ? null : String(field.raw))} · 规范值 ${displayValue(field.value)}</li>`).join('');
      return `${cells}<tr class="preview-detail"><td colspan="9"><div class="detail-grid">
        ${renderRowDecision(row, decision, compounds)}${issues}
        ${locations ? `<ul class="parse-issues">${locations}</ul>` : ''}
        <details><summary>字段来源与原值</summary><p>${escapeHtml(row.source.fileName)} · ${escapeHtml(row.source.sheetName ?? sheetFallbackName())} · 源第 ${row.source.rowNumber ?? '—'} 行</p><ul>${evidence}</ul></details>
      </div></td></tr>`;
    }).join('');

    const pager = `<div class="pager">
      <span>共 ${filtered.length} 条，第 ${page} / ${pageCount} 页</span>
      <div class="pager-btns">
        <button type="button" class="btn btn--small btn--ghost" data-page="prev" ${page <= 1 ? 'disabled' : ''}>上一页</button>
        <button type="button" class="btn btn--small btn--ghost" data-page="next" ${page >= pageCount ? 'disabled' : ''}>下一页</button>
      </div>
    </div>`;

    const globalIssues = preview.issues.length > 0
      ? `<ul class="parse-issues">${preview.issues.map(issue => `<li><strong>${escapeHtml(severityLabels[issue.severity])}</strong> ${escapeHtml(issue.message)}</li>`).join('')}</ul>`
      : '';
    const allDecided = preview.rows.length > 0 && decisions.size === preview.rows.length;

    return `<div class="wizard-step wizard-step--preview">
      <div class="step-head-bar">
        <h3 class="step-title" tabindex="-1">预览与校验</h3>
        <span class="preview-progress-pill" data-complete="${String(allDecided)}">库存修订 #${preview.inventoryRevision ?? '—'} · 已决定 ${decisions.size} / ${preview.rows.length} 行</span>
      </div>
      ${state.notice ? `<p class="wizard-notice" role="status">${escapeHtml(state.notice)}</p>` : ''}
      ${commitError ? renderImportFailure(commitError) : ''}
      ${globalIssues}
      <div class="preview-toolbar">
        <div class="chip-row">${chips}</div>
        <div class="wizard-actions import-review-actions">
          <button type="button" class="btn btn--small" data-action="batch-unlinked" ${busy ? 'disabled' : ''}>本页无异常行保留未关联</button>
          <button type="button" class="btn btn--small" data-action="batch-skip-blocked" ${busy ? 'disabled' : ''}>跳过本页被阻止行</button>
          <button type="button" class="btn btn--small btn--ghost" data-action="refresh-preview" ${busy ? 'disabled' : ''}>重新比对库存</button>
        </div>
      </div>
      <div class="table-scroll table-scroll--tall">
        <table class="data-table data-table--preview">
          <thead><tr><th>状态</th><th>试剂名称</th><th>CAS</th><th class="td--num">MW</th><th>位置候选</th><th>来源</th><th>重复候选</th><th>来源与复核</th><th>处理决定</th></tr></thead>
          <tbody>${rowsHtml || '<tr><td colspan="9" class="wizard-empty">当前筛选没有记录。</td></tr>'}</tbody>
        </table>
      </div>
      ${pager}
    </div>`;
  };

  const renderConfirmStep = (): string => {
    if (!reviewed || !prepared) return '<p class="wizard-empty">请返回预览并完成准备。</p>';
    const stat = (label: string, value: number): string =>
      `<div class="stat"><span class="stat-value">${value}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;
    const blockReason = access.writeBlock();
    return `<div class="wizard-step">
      <div class="step-head-bar">
        <h3 class="step-title" tabindex="-1">核对待提交计划</h3>
        <span class="badge ${access.canWrite ? 'badge--ok' : 'badge--warn'}">${access.canWrite ? (access.isolated ? '隔离验收可提交' : '已就绪可提交') : '只读写门禁拦截'}</span>
      </div>
      <p class="step-desc">已核对库存修订 #${prepared.expectedInventoryRevision} 和全部人工决定。${escapeHtml(blockReason ?? (access.isolated ? '提交范围为隔离测试数据库。' : '提交范围为此浏览器的本地库存。'))}</p>
      <div class="summary-grid">
        ${stat('将新增化合物', reviewed.compounds)}
        ${stat('将新增库存瓶', reviewed.items)}
        ${stat('明确跳过', reviewed.skipped)}
        ${stat('涉及源记录', reviewed.sourceRows)}
      </div>
      <div class="confirm-note">
        <p><span>导入文件</span> <strong>${escapeHtml(prepared.workbook.fileName)}</strong> · ${prepared.selections.length} 个已确认工作表</p>
        <p><span>请求号</span> <code>${escapeHtml(prepared.requestId)}</code></p>
        <p><span>计划指纹</span> <code>${escapeHtml(prepared.planFingerprint)}</code></p>
      </div>
      ${state.notice ? `<p class="wizard-notice" role="status">${escapeHtml(state.notice)}</p>` : ''}
      ${commitError ? renderImportFailure(commitError) : ''}
      <div class="commit-gate-card" data-readonly="${String(!access.canWrite)}">
        <div class="commit-gate-text">
          <span class="commit-gate-title">${access.canWrite ? `确认写入${stock}` : '当前页面受写入门禁保护（仅可预览）'}</span>
          <span class="commit-gate-desc">${escapeHtml(blockReason ?? '单事务原子提交，写入前校验修订号，失败自动回滚并保留原请求号。')}</span>
        </div>
        <div class="wizard-actions">
          ${writeStarted ? '<button type="button" class="btn btn--small" data-action="recover-receipt">查询原请求回执</button>' : ''}
          <button type="button" class="btn btn--small btn--primary" data-action="commit" ${!access.canWrite || busy ? 'disabled' : ''}>${busy ? '正在核对回执或写入…' : access.canWrite ? '提交' + stock : '当前页面仅可预览'}</button>
        </div>
      </div>
    </div>`;
  };

  const formatPatchSummary = (update: BackfillUpdate): string => {
    const parts: string[] = [];
    if (update.patch.mw !== undefined) parts.push(`MW ${update.patch.mw}`);
    if (update.patch.cas !== undefined) parts.push(`CAS ${update.patch.cas}`);
    if (update.patch.density !== undefined) parts.push(`密度 ${update.patch.density.value} g/mL`);
    return parts.join(' · ');
  };

  const renderQuickMappingDetails = (): string => {
    if (!state.workbook || state.sheets.length === 0) return '';
    const chosen = selectedSheets();
    const active = chosen.find((item) => item.sheet.sheetId === state.activeSheetId) ?? chosen[0] ?? state.sheets[0];
    if (!active) return '';
    state.activeSheetId = active.sheet.sheetId;
    const totalMapped = chosen.reduce((sum, item) => sum + item.mapping.columns.length, 0);

    const sheetBar = state.sheets.length > 1
      ? `<div class="quick-sheet-bar">${state.sheets.map((item) =>
          `<label class="quick-sheet-chip">
            <input type="checkbox" data-sheet="${escapeHtml(item.sheet.sheetId)}" ${item.selected ? 'checked' : ''}>
            <button type="button" class="quick-sheet-name${item.sheet.sheetId === active.sheet.sheetId ? ' is-active' : ''}" data-sheet-tab="${escapeHtml(item.sheet.sheetId)}">${escapeHtml(sheetDisplayName(item.sheet))} (${item.sheet.rowCount}行)</button>
          </label>`).join('')}</div>`
      : '';

    const headerCells = new Map<number, string | null>();
    for (const row of active.sheet.rows) {
      if (row.rowNumber !== active.headerRow) continue;
      for (const cell of row.cells) headerCells.set(cell.columnIndex, cell.displayText);
    }
    const dataCells = new Map<number, string | null>();
    for (const row of active.sheet.rows) {
      if (row.rowNumber < active.firstDataRow) continue;
      for (const cell of row.cells) if (!dataCells.has(cell.columnIndex)) dataCells.set(cell.columnIndex, cell.displayText);
      if (dataCells.size > 0) break;
    }
    const columns = [...headerCells.keys()].sort((left, right) => left - right);
    const mappedByColumn = new Map(active.mapping.columns.map((column) => [column.columnIndex, column.target]));
    const rowsHtml = columns.map((column) => {
      const target = mappedByColumn.get(column);
      const options = ['<option value="">— 忽略 —</option>', ...importFields.map((field) =>
        `<option value="${field}" ${field === target ? 'selected' : ''}>${escapeHtml(fieldLabel(field))}</option>`)].join('');
      return `<tr>
        <td>${escapeHtml(headerCells.get(column) ?? `第 ${column} 列`)}</td>
        <td><span class="field-sample" title="${escapeHtml(dataCells.get(column) ?? '—')}">${escapeHtml(dataCells.get(column) ?? '—')}</span></td>
        <td><select class="select select--cell" data-map="${escapeHtml(active.sheet.sheetId)}:${column}">${options}</select></td>
      </tr>`;
    }).join('');

    return `<details class="quick-mapping-details" data-quick-mapping ${quickMappingOpen ? 'open' : ''}>
      <summary>查看/调整字段对应（已识别 ${totalMapped} 列 · ${chosen.length} 个工作表）</summary>
      <div class="quick-mapping-body">
        ${sheetBar}
        <div class="quick-mapping-bar">
          <label class="field-inline"><span>表头行</span><input class="cell-input cell-input--num quick-row-num" type="number" min="1" max="${maxRowOf(active.sheet)}" value="${active.headerRow}" data-header="${escapeHtml(active.sheet.sheetId)}"></label>
          <label class="field-inline"><input type="checkbox" data-mw-unit="${escapeHtml(active.sheet.sheetId)}" ${active.mapping.averageMolarMassUnit ? 'checked' : ''}><span>MW 默认 g/mol</span></label>
          <label class="field-inline"><input type="checkbox" data-density-unit="${escapeHtml(active.sheet.sheetId)}" ${active.mapping.densityUnit ? 'checked' : ''}><span>密度默认 g/mL</span></label>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>原始列名</th><th>首行示例</th><th>对应字段</th></tr></thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      </div>
    </details>`;
  };

  const renderQuickStep1 = (): string => {
    const info = state.fileInfo;
    const statusClass = state.parseStatus === 'parsing' ? 'file-status--busy'
      : state.parseStatus === 'ready' ? 'file-status--ok'
        : state.parseStatus === 'failed' || state.parseStatus === 'cancelled' ? 'file-status--error' : '';
    const statusText = state.parseStatus === 'idle' ? '尚未选择文件'
      : state.parseStatus === 'parsing' ? '正在解析…'
        : state.parseStatus === 'ready' ? '解析完成'
          : state.parseStatus === 'cancelled' ? '已取消解析'
            : '解析失败';
    const actions = state.parseStatus === 'parsing'
      ? '<button type="button" class="btn btn--small" data-action="cancel-parse">取消解析</button>'
      : '<button type="button" class="btn btn--small btn--primary" data-action="pick-file"><svg class="icon" aria-hidden="true"><use href="#i-upload" /></svg><span>选择本地表格</span></button>';

    const fileMeta = info
      ? `<div class="file-card ${state.parseStatus === 'failed' ? 'file-card--error' : ''}">
          <span class="file-icon" aria-hidden="true">${escapeHtml(info.extension.replace('.', '').toUpperCase())}</span>
          <div class="file-meta">
            <p class="file-name">${escapeHtml(info.name)}</p>
            <p class="file-note">${formatBytes(info.size)} · ${escapeHtml(info.extension)}${state.workbook ? ` · ${state.workbook.sheets.length} 个工作表` : ''}</p>
          </div>
          <span class="file-status ${statusClass}">${escapeHtml(statusText)}</span>
        </div>`
      : '';

    const mappingErr = state.parseStatus === 'ready' ? (selectionProblem() ?? mappingConflict()) : null;
    let summaryHtml = '';
    if (state.parseStatus === 'ready') {
      if (mappingErr) {
        quickMappingOpen = true;
        summaryHtml = `<section class="quick-summary-card quick-summary-card--warn">
          <p class="quick-summary-headline">${escapeHtml(mappingErr)}</p>
          <p class="quick-summary-sub">请展开下方「查看/调整字段对应」确认工作表或指定试剂名称列，确认后将自动重新统计。</p>
          ${renderQuickMappingDetails()}
        </section>`;
      } else if (state.previewStatus === 'loading') {
        summaryHtml = `<section class="quick-summary-card">
          <p class="quick-summary-headline">正在自动识别字段并统计可导入试剂…</p>
        </section>`;
      } else if (state.previewStatus === 'failed') {
        summaryHtml = `<section class="quick-summary-card quick-summary-card--warn">
          <p class="quick-summary-headline">自动预览失败</p>
          <ul class="parse-issues">${state.previewIssues.map((issue) => `<li>${escapeHtml(issue.message)}</li>`).join('')}</ul>
          <button type="button" class="btn btn--small" data-action="refresh-preview">重试自动识别</button>
        </section>`;
      } else if (quickPlan) {
        const skips: string[] = [];
        if (quickPlan.skippedBlankCount > 0) skips.push(`已自动跳过 ${quickPlan.skippedBlankCount} 个空行`);
        if (quickPlan.skippedInvalidCount > 0) skips.push(`${quickPlan.skippedInvalidCount} 条缺品名无法导入`);
        if (quickPlan.duplicateCount > 0 && quickSkipDuplicates) skips.push(`跳过 ${quickPlan.skippedDuplicateCount} 条疑似重复`);
        const skipNote = skips.length > 0 ? `（${skips.join(' / ')}）` : '（未发现空行或无效行）';
        const dupControl = quickPlan.duplicateCount > 0
          ? `<label class="quick-dup-opt">
              <input type="checkbox" data-quick-skip-dup ${quickSkipDuplicates ? 'checked' : ''}>
              <span>发现 <strong>${quickPlan.duplicateCount}</strong> 条疑似重复记录，自动跳过重复（取消勾选则保留为独立库存瓶，或<button type="button" class="quick-link-btn" data-action="switch-detailed">切换逐条核对</button>）</span>
            </label>`
          : '';
        summaryHtml = `<section class="quick-summary-card" data-quick-summary>
          <div class="quick-summary-top">
            <p class="quick-summary-headline">识别到 <strong>${quickPlan.importableCount}</strong> 条可导入试剂<span class="quick-summary-skip">${escapeHtml(skipNote)}</span></p>
            <span class="badge ${quickPlan.importableCount > 0 ? 'badge--ok' : 'badge--warn'}">${quickPlan.importableCount > 0 ? '可直接入库' : '无可导入行'}</span>
          </div>
          <p class="quick-summary-sub">有啥填啥，空行与缺品名行已自动跳过；导入完成后立即进入「缺失数据体检与补全」。</p>
          ${dupControl}
          ${renderQuickMappingDetails()}
        </section>`;
      }
    }

    const parseIssues = state.parseIssues.length > 0 && state.parseStatus === 'failed'
      ? `<ul class="parse-issues">${state.parseIssues.slice(0, 6).map((issue) => `<li><strong>${escapeHtml(severityLabels[issue.severity])}</strong> ${escapeHtml(issue.message)}</li>`).join('')}</ul>`
      : '';

    return `<div class="wizard-step quick-step">
      <div class="quick-upload-row">
        <div class="dropzone quick-dropzone" data-dropzone>
          <span class="dropzone-icon" aria-hidden="true"><svg class="icon" aria-hidden="true"><use href="#i-upload" /></svg></span>
          <div class="quick-dropzone-text">
            <p class="dropzone-title">拖入试剂库存表（.xlsx / .csv），或点击选择文件</p>
            <p class="dropzone-note">全程本机离线解析，自动识别表头与字段，静默跳过空行（上限 20 MiB）。</p>
          </div>
          ${actions}
        </div>
        <div class="quick-file-tools">
          <label class="field-inline"><span>CSV 编码</span>
            <select class="select select--small" data-encoding ${state.parseStatus === 'parsing' ? 'disabled' : ''}>
              ${[['utf-8', 'UTF-8'], ['gb18030', 'GB18030'], ['gbk', 'GBK']].map(([value, label]) =>
                `<option value="${value}" ${csvEncoding === value ? 'selected' : ''}>${label}</option>`).join('')}
            </select>
          </label>
          ${access.latestReceiptKey() ? '<button type="button" class="btn btn--small btn--ghost" data-action="recover-receipt">查询最近回执</button>' : ''}
        </div>
      </div>
      ${fileMeta}
      ${commitError ? renderImportFailure(commitError) : ''}
      ${state.notice ? `<p class="wizard-notice" role="status">${escapeHtml(state.notice)}</p>` : ''}
      ${state.parseNote ? `<p class="wizard-notice">${escapeHtml(state.parseNote)}</p>` : ''}
      ${parseIssues}
      ${summaryHtml}
      <input id="wizard-file" type="file" accept=".xlsx,.csv" hidden>
    </div>`;
  };

  const renderQuickStep2 = (): string => {
    if (!outcome) return '';
    const { counts } = outcome;
    const title = outcome.status === 'already-imported' ? '已恢复原提交回执' : access.isolated ? '测试库存已提交' : '本地库存导入完成';
    const blockReason = access.writeBlock();

    let healthHtml = '';
    if (quickHealthLoading) {
      healthHtml = '<section class="quick-health-card"><p class="quick-summary-headline">正在体检本批导入试剂的缺失物性…</p></section>';
    } else if (quickHealth) {
      const missingItems = quickHealth.items.filter((item) => item.missingMw || item.missingCas || item.missingDensity);
      const missingListHtml = missingItems.length > 0
        ? `<details class="quick-missing-details">
            <summary>展开查看缺失项试剂列表（共 ${missingItems.length} 条）</summary>
            <ul class="quick-missing-list">${missingItems.slice(0, 80).map((item) => {
              const tags = [
                item.missingMw ? '<span class="badge badge--warn">缺 MW</span>' : '',
                item.missingCas ? '<span class="badge badge--neutral">缺 CAS</span>' : '',
                item.missingDensity ? '<span class="badge badge--neutral">缺密度</span>' : '',
              ].filter(Boolean).join('');
              return `<li><span class="quick-missing-name" title="${escapeHtml(item.name)}">${escapeHtml(item.name)}</span><span class="quick-missing-tags">${tags}</span></li>`;
            }).join('')}${missingItems.length > 80 ? `<li class="quick-missing-more">仅展示前 80 条（共 ${missingItems.length} 条）</li>` : ''}</ul>
          </details>`
        : '';

      const labels = new Map(quickHealth.items.map(item => [item.inventoryItemId, batchLabel(item)]));
      const renderUpdates = (updates: readonly BackfillUpdate[]) => {
        const lines = updates.map(item => ({
          label: labels.get(item.inventoryItemId) ?? item.name,
          detail: item.matchReason + ' · ' + formatPatchSummary(item),
        }));
        const first = lines.slice(0, 8).map(({ label, detail }) =>
          `<li><strong>${escapeHtml(label)}</strong><span>${escapeHtml(detail)}</span></li>`).join('');
        const rest = lines.slice(8).map(({ label, detail }) => label + ' · ' + detail).join('\n');
        return `<ul class="quick-backfill-list">${first}</ul>`
          + (rest ? `<details><summary>查看其余 ${lines.length - 8} 条待写记录</summary><pre class="quick-prompt-pre">${escapeHtml(rest)}</pre></details>` : '');
      };
      const renderProblems = (messages: readonly string[]) => {
        if (!messages.length) return '';
        const first = messages.slice(0, 5).map(message => `<li>${escapeHtml(message)}</li>`).join('');
        return `<ul class="parse-issues">${first}</ul>`
          + (messages.length > 5 ? `<details><summary>查看其余 ${messages.length - 5} 条提示</summary><pre class="quick-prompt-pre">${escapeHtml(messages.slice(5).join('\n'))}</pre></details>` : '');
      };
      const catalogPreviewHtml = quickCatalogMatches
        ? `<div class="quick-backfill-preview" data-catalog-preview>
            <div class="quick-backfill-preview-head">
              <span>可补全 <strong>${quickCatalogMatches.updates.length}</strong> 条（仅填空项）</span>
              <button type="button" class="btn btn--small btn--primary" data-action="quick-catalog-apply" ${!access.canWrite || busy || !quickCatalogMatches.updates.length ? 'disabled' : ''}>一键写入补全</button>
            </div>
            ${renderUpdates(quickCatalogMatches.updates)}
            ${quickCatalogMatches.conflicts.length ? '<p>以下记录已跳过，请在库存管理中逐瓶核对。</p>' : ''}
            ${renderProblems(quickCatalogMatches.conflicts)}
          </div>`
        : '';

      const aiPromptText = missingItems.length > 0 ? buildAiBackfillPrompt(quickHealth.items) : '';
      const aiPreviewHtml = quickAiParsed !== null
        ? `<div class="quick-backfill-preview" data-ai-preview>
            <div class="quick-backfill-preview-head">
              <span>识别到 <strong>${quickAiParsed.updates.length}</strong> 条可补全记录${quickAiParsed.skippedExistingCount > 0 ? `（保留原值跳过 ${quickAiParsed.skippedExistingCount} 条）` : ''}${quickAiParsed.unmatchedNames.length > 0 ? `（未匹配本批 ${quickAiParsed.unmatchedNames.length} 条）` : ''}</span>
              <button type="button" class="btn btn--small btn--primary" data-action="quick-ai-apply" ${!access.canWrite || busy || quickAiParsed.updates.length === 0 ? 'disabled' : ''}>确认写入补全</button>
            </div>
            ${renderUpdates(quickAiParsed.updates)}
            ${renderProblems(quickAiParsed.rejectedMessages)}
          </div>`
        : '';

      const backfillSectionHtml = missingItems.length === 0
        ? '<p class="quick-all-good">本批导入试剂的分子量、CAS 号与密度均已齐全，无需额外补全。</p>'
        : `<div class="quick-backfill-grid">
            <div class="quick-method-card">
              <div class="quick-method-head">
                <span class="quick-method-badge">办法一</span>
                <h4>内置 1,888 化合物库一键离线补全</h4>
              </div>
              <p class="quick-method-desc">按 CAS 或唯一品名匹配，仅补空项。请核对候选身份与瓶号，有冲突的记录将跳过。</p>
              <div class="quick-method-actions">
                <button type="button" class="btn btn--small" data-action="quick-catalog-match" ${quickCatalogLoading || busy ? 'disabled' : ''}>${quickCatalogLoading ? '正在加载内置库…' : '用内置化合物库自动匹配'}</button>
              </div>
              ${catalogPreviewHtml}
            </div>

            <div class="quick-method-card">
              <div class="quick-method-head">
                <span class="quick-method-badge">办法二</span>
                <h4>复制给 AI 补全 + 粘贴回填（100% 离线）</h4>
              </div>
              <p class="quick-method-desc">仅在允许分享数据时复制清单。粘贴结果后核对瓶号与 CAS，同名记录请保留行标识。确认写入不会将数据标记为已核验。</p>
              <div class="quick-method-actions">
                <button type="button" class="btn btn--small" data-action="quick-copy-prompt">复制缺失清单与 AI 提示词</button>
                ${quickCopyStatus ? `<span class="quick-copy-status" role="status">${escapeHtml(quickCopyStatus)}</span>` : ''}
              </div>
              <details class="quick-prompt-details">
                <summary>查看提示词内容</summary>
                <pre class="quick-prompt-pre">${escapeHtml(aiPromptText)}</pre>
              </details>
              <textarea id="quick-ai-paste" class="quick-ai-textarea" rows="4" data-quick-ai-paste placeholder="粘贴 AI 返回的 JSON 数组（如 [{&quot;name&quot;:&quot;乙醇&quot;,&quot;mw&quot;:46.07,&quot;cas&quot;:&quot;64-17-5&quot;}]）或制表符分隔行…">${escapeHtml(quickAiPasteText)}</textarea>
              <div class="quick-method-actions">
                <button type="button" class="btn btn--small" data-action="quick-ai-parse" ${busy ? 'disabled' : ''}>识别并回填</button>
                ${blockReason ? `<span class="quick-gate-note">${escapeHtml(blockReason)}</span>` : ''}
              </div>
              ${aiPreviewHtml}
            </div>
          </div>`;

      healthHtml = `<section class="quick-health-card" data-quick-health>
        <div class="quick-health-head">
          <h4>缺失数据体检与补全</h4>
          <span class="badge ${quickHealth.missingAnyCount === 0 ? 'badge--ok' : 'badge--warn'}">共检查 ${quickHealth.totalItems} 条</span>
        </div>
        <div class="quick-health-stats">
          <div class="quick-stat-pill" data-missing-mw="${quickHealth.missingMwCount}"><span>缺分子量 (MW)</span><strong>${quickHealth.missingMwCount}</strong></div>
          <div class="quick-stat-pill" data-missing-cas="${quickHealth.missingCasCount}"><span>缺 CAS 号</span><strong>${quickHealth.missingCasCount}</strong></div>
          <div class="quick-stat-pill" data-missing-density="${quickHealth.missingDensityCount}"><span>缺密度</span><strong>${quickHealth.missingDensityCount}</strong></div>
        </div>
        ${quickHealthNotice ? `<p class="wizard-notice" role="status">${escapeHtml(quickHealthNotice)}</p>` : ''}
        ${missingListHtml}
        ${backfillSectionHtml}
      </section>`;
    }

    return `<div class="wizard-step quick-step">
      <section class="quick-receipt-bar" role="status">
        <div class="quick-receipt-main">
          <h3 class="step-title" tabindex="-1">${escapeHtml(title)}</h3>
          <p>本次已新增 <strong>${counts.items}</strong> 瓶库存、<strong>${counts.compounds}</strong> 个化合物，跳过 ${counts.skipped} 行。</p>
        </div>
        <span class="badge badge--ok">修订 ${outcome.inventoryRevisionBefore} → ${outcome.inventoryRevisionAfter}</span>
      </section>
      ${healthHtml}
    </div>`;
  };

  const renderBody = (): void => {
    if (mode === 'quick') {
      bodyEl.innerHTML = outcome ? renderQuickStep2() : renderQuickStep1();
      state.footNote = outcome
        ? (quickHealth?.missingAnyCount ? `还有 ${quickHealth.missingAnyCount} 条试剂存在可补全的缺失字段。` : '本批导入与体检已完成。')
        : (access.writeBlock() ?? (quickPlan && quickPlan.importableCount > 0
            ? `已准备就绪，将导入 ${quickPlan.importableCount} 条试剂。`
            : '选择 .xlsx 或 .csv 文件后自动解析并生成一键导入汇总。'));
      renderFoot();
      return;
    }

    if (outcome) bodyEl.innerHTML = renderImportReceipt(outcome, access.isolated);
    else if (state.step === 1) bodyEl.innerHTML = renderFileStep();
    else if (state.step === 2) bodyEl.innerHTML = renderSheetStep();
    else if (state.step === 3) bodyEl.innerHTML = renderMappingStep();
    else if (state.step === 4) bodyEl.innerHTML = renderPreviewStep();
    else bodyEl.innerHTML = renderConfirmStep();
    state.footNote = canAdvance();
    renderFoot();
  };

  const focusStepTitle = (): void => {
    bodyEl.querySelector<HTMLElement>('.step-title')?.focus();
  };

  const renderAll = (): void => {
    renderStepper();
    renderBody();
    focusStepTitle();
  };

  const parseFile = async (file: File): Promise<void> => {
    parseRequest += 1;
    const request = parseRequest;
    lastFile = file;
    state.notice = null;
    abortController?.abort();
    const controller = new AbortController();
    abortController = controller;
    state.parseStatus = 'parsing';
    state.parseNote = null;
    state.parseIssues = [];
    state.workbook = null;
    state.sheets = [];
    state.fileInfo = { name: file.name, size: file.size, extension: extensionOf(file.name) };
    invalidatePreview();
    renderAll();
    if (!SUPPORTED_EXTENSIONS.includes(extensionOf(file.name))) {
      state.parseStatus = 'failed';
      state.parseNote = `${extensionOf(file.name) || '未知'} 格式尚未支持，目前只接受 .xlsx 与 .csv。`;
      state.parseIssues = [];
      renderAll();
      return;
    }
    let result: WorkbookParseResult;
    try {
      const { parseWorkbook } = await import('../../import/parse-workbook');
      result = await parseWorkbook(file, { csvEncoding }, controller.signal);
    } catch (error) {
      if (request !== parseRequest) return;
      state.parseStatus = 'failed';
      state.parseNote = `解析过程异常：${error instanceof Error ? error.message : String(error)}`;
      renderAll();
      return;
    }
    if (request !== parseRequest) return;
    if (result.status === 'cancelled') {
      state.parseStatus = 'cancelled';
      state.parseNote = '解析已取消，未保留任何中间结果。';
      renderAll();
      return;
    }
    if (result.status !== 'success') {
      state.parseStatus = 'failed';
      state.parseIssues = result.issues;
      state.parseNote = '文件被拒绝，请检查格式与大小限制（不超过 20 MiB）。';
      renderAll();
      return;
    }
    const workbook = result.workbook;
    state.workbook = workbook;
    state.parseIssues = result.issues;
    state.parseStatus = 'ready';
    state.parseNote = null;
    if (mode === 'quick') {
      const built: SheetState[] = workbook.sheets.map(sheet => {
        const headerRow = pickBestHeaderRow(sheet);
        const mapping = buildQuickMapping(sheet, headerRow);
        const hasName = mapping.columns.some(col => ['name', 'nameZh', 'nameEn'].includes(col.target));
        const hasData = sheet.rows.some(row => row.rowNumber > headerRow);
        return {
          sheet,
          selected: sheet.visibility === 'visible' && hasName && hasData,
          headerRow,
          firstDataRow: headerRow + 1,
          locationText: '',
          locationConfirmed: false,
          laboratoryId: '',
          mapping,
          mappingTouched: false,
        };
      });
      if (!built.some(item => item.selected)) {
        const fallback = built.find(item => item.sheet.visibility === 'visible' && item.sheet.rowCount > 0) ?? built[0];
        if (fallback) fallback.selected = true;
      }
      state.sheets = built;
      state.activeSheetId = (state.sheets.find(item => item.selected) ?? state.sheets[0])?.sheet.sheetId ?? null;
      quickMappingOpen = false;
      renderAll();
      if (!selectionProblem() && !mappingConflict()) {
        void runPreview();
      }
      return;
    }
    state.sheets = workbook.sheets.map(sheet => {
      const headerRow = sheet.headerCandidates[0] ?? 1;
      return {
        sheet,
        selected: sheet.visibility === 'visible',
        headerRow,
        firstDataRow: headerRow + 1,
        locationText: '',
        locationConfirmed: false,
        laboratoryId: '',
        mapping: defaultMapping(sheet, headerRow),
        mappingTouched: false,
      };
    });
    state.activeSheetId = (state.sheets.find(item => item.selected) ?? state.sheets[0])?.sheet.sheetId ?? null;
    renderAll();
  };

  const runPreview = async (): Promise<void> => {
    if (!state.workbook || busy) return;
    const workbook = state.workbook;
    invalidatePreview();
    const request = previewRequest;
    state.notice = null;
    state.previewStatus = 'loading';
    renderAll();
    try {
      const current = await access.getSnapshot();
      if (request !== previewRequest) return;
      const result = await previewImport(workbook, buildSelections(), buildMappings(), current);
      if (request !== previewRequest) return;
      snapshot = current;
      knownLaboratoryIds = [...new Set(current.items.flatMap(item => item.laboratoryId ? [item.laboratoryId] : []))].sort();
      state.preview = result;
      previewRows = new Map(result.rows.map(row => [row.rowKey, row]));
      state.previewIssues = result.issues;
      state.previewStatus = result.previewId === null ? 'failed' : 'ready';
      quickPlan = result.previewId !== null ? analyzeQuickPreview(result, quickSkipDuplicates) : null;
    } catch (error) {
      if (request !== previewRequest) return;
      state.previewStatus = 'failed';
      state.previewIssues = [{ code: 'inventory-read-failed', severity: 'error',
        message: error instanceof Error ? error.message : '无法读取当前库存快照。',
        source: { fileName: workbook.fileName, sheetId: null, sheetName: null, rowNumber: null }, columnIndex: null, fieldPath: null }];
    }
    renderAll();
  };

  const stale = (message: string): void => {
    invalidatePreview();
    if (mode === 'detailed') state.step = 4;
    state.notice = message;
    renderAll();
  };

  async function checkRevision(): Promise<void> {
    if (closed || busy || outcome || revisionReadInProgress || snapshot === null || state.previewStatus !== 'ready') return;
    const request = previewRequest;
    const expected = snapshot.inventoryRevision;
    revisionReadInProgress = true;
    try {
      const current = await access.getInventoryRevision();
      if (!closed && !busy && !outcome && request === previewRequest && current !== expected) {
        stale('库存已变化，旧预览和本次人工决定已失效。请重新比对。');
      }
    } catch {
      if (!closed && !busy && request === previewRequest && !outcome) stale('无法核对当前库存修订。请重新生成预览后再继续。');
    } finally {
      revisionReadInProgress = false;
    }
  }

  async function loadPostImportHealth(): Promise<void> {
    if (!outcome || closed) return;
    quickHealthLoading = true;
    renderBody();
    try {
      const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
      const archive = await repo.readInventoryArchive();
      if (closed) return;
      quickCatalogMatches = null;
      quickAiParsed = null;
      quickHealth = inspectBatchMissing(archive, outcome.inventoryItemIds);
    } catch {
      if (!closed) {
        quickHealth = null;
        quickHealthNotice = '读取刚导入的库存体检数据失败，请关闭后在库存管理中核对。';
      }
    } finally {
      quickHealthLoading = false;
      if (!closed) renderBody();
    }
  }

  async function quickCommit(): Promise<void> {
    if (busy || outcome || !access.canWrite || !snapshot || !state.workbook || !state.preview?.previewId || !quickPlan || quickPlan.importableCount === 0) {
      return;
    }
    busy = true;
    commitError = null;
    state.notice = null;
    renderBody();
    try {
      const input = {
        requestId: crypto.randomUUID(),
        previewId: state.preview.previewId,
        expectedInventoryRevision: snapshot.inventoryRevision,
        workbook: state.workbook,
        selections: buildSelections(),
        mappings: buildMappings(),
        decisions: [...quickPlan.decisions],
      };
      let prep = await access.prepare(input);
      const recent = prep.status === 'prepared' ? access.receiptKeyForPlan(prep.request.planFingerprint) : null;
      if (prep.status === 'prepared' && recent) {
        prep = await access.prepare({ ...input, requestId: recent.requestId });
      }
      if (closed) return;
      if (prep.status !== 'prepared') {
        applyCommitResult(prep);
        return;
      }
      prepared = prep.request;
      reviewed = prep.summary;
      let result = await access.getReceipt(prep.request.requestId, prep.request.planFingerprint);
      if (closed) return;
      if (result === null) {
        writeStarted = true;
        result = await access.commit(prep.request);
      }
      if (!closed) applyCommitResult(result);
    } catch (error) {
      if (!closed) state.notice = error instanceof Error ? error.message : '导入提交发生异常，请重试。';
    } finally {
      busy = false;
      if (!closed) {
        renderAll();
        if (outcome && mode === 'quick') void loadPostImportHealth();
      }
    }
  }

  async function quickCatalogMatch(): Promise<void> {
    if (!quickHealth || quickCatalogLoading || busy) return;
    quickCatalogLoading = true;
    quickHealthNotice = null;
    renderBody();
    try {
      const { loadCatalog } = await import('../../catalog/library');
      if (closed || !quickHealth) return;
      quickCatalogMatches = reviewBatchWithCatalog(quickHealth.items, loadCatalog().entries);
    } catch {
      if (!closed) quickHealthNotice = '加载内置化合物库失败，请稍后重试。';
    } finally {
      quickCatalogLoading = false;
      if (!closed) renderBody();
    }
  }

  async function quickCatalogApply(): Promise<void> {
    if (!quickHealth || !quickCatalogMatches || quickCatalogMatches.updates.length === 0 || !access.canWrite || busy) return;
    busy = true;
    quickHealthNotice = null;
    renderBody();
    try {
      const res = await applyBackfillUpdates(
        workbenchDatabaseName(),
        access.writeBlock,
        quickCatalogMatches.updates,
        { kind: 'external-reference', reference: '内置 1,888 化合物库离线补全' },
        quickHealth.inventoryRevision,
      );
      if (closed) return;
      quickCatalogMatches = null;
      quickAiParsed = null;
      quickHealthNotice = `已从内置化合物库补全 ${res.appliedCount} 条记录（库存修订 #${res.revision}）。`;
    } catch (error) {
      if (!closed) quickHealthNotice = error instanceof Error ? error.message : '补全写入失败，请重试。';
    } finally {
      busy = false;
      if (!closed) await loadPostImportHealth();
    }
  }

  async function quickCopyPrompt(): Promise<void> {
    if (!quickHealth) return;
    const text = buildAiBackfillPrompt(quickHealth.items);
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        quickCopyStatus = '已复制到剪贴板';
      } else {
        quickCopyStatus = '请展开下方提示词手动复制';
      }
    } catch {
      quickCopyStatus = '剪贴板不可用，请展开下方提示词手动复制';
    }
    if (!closed) renderBody();
  }

  function quickAiParse(): void {
    if (!quickHealth) return;
    const textarea = dialogEl.querySelector<HTMLTextAreaElement>('#quick-ai-paste');
    if (textarea) quickAiPasteText = textarea.value;
    quickHealthNotice = null;
    quickAiParsed = parseAiBackfillInput(quickAiPasteText, quickHealth.items);
    renderBody();
  }

  async function quickAiApply(): Promise<void> {
    if (!quickHealth || !quickAiParsed || quickAiParsed.updates.length === 0 || !access.canWrite || busy) return;
    busy = true;
    quickHealthNotice = null;
    renderBody();
    try {
      const res = await applyBackfillUpdates(
        workbenchDatabaseName(),
        access.writeBlock,
        quickAiParsed.updates,
        { kind: 'user-input', reference: '离线粘贴补全（用户确认写入，数据待核验）' },
        quickHealth.inventoryRevision,
      );
      if (closed) return;
      quickAiParsed = null;
      quickCatalogMatches = null;
      quickAiPasteText = '';
      quickHealthNotice = `已通过离线粘贴补全 ${res.appliedCount} 条记录（库存修订 #${res.revision}）。`;
    } catch (error) {
      if (!closed) quickHealthNotice = error instanceof Error ? error.message : '粘贴补全写入失败，请重试。';
    } finally {
      busy = false;
      if (!closed) await loadPostImportHealth();
    }
  }

  function switchMode(nextMode: WizardMode): void {
    if (busy || mode === nextMode) return;
    mode = nextMode;
    commitError = null;
    state.notice = null;
    if (nextMode === 'detailed') {
      state.step = state.parseStatus === 'ready' && state.workbook ? 2 : 1;
      if (state.workbook && state.sheets.length > 0) {
        invalidatePreview();
      }
      renderAll();
    } else {
      renderAll();
      if (state.parseStatus === 'ready' && state.workbook && !outcome && !selectionProblem() && !mappingConflict()) {
        void runPreview();
      }
    }
  }

  function applyCommitResult(result: ImportResult): void {
    if ('batchId' in result) {
      outcome = result;
      commitError = null;
    } else if (result.status === 'stale-preview') {
      stale(result.message);
      commitError = result;
    } else {
      commitError = result;
    }
  }

  async function prepareCommit(): Promise<void> {
    if (busy || !snapshot || !state.workbook || !state.preview?.previewId) return;
    const input = {
      requestId: crypto.randomUUID(), previewId: state.preview.previewId, expectedInventoryRevision: snapshot.inventoryRevision,
      workbook: state.workbook, selections: buildSelections(), mappings: buildMappings(), decisions: [...decisions.values()],
    };
    busy = true;
    commitError = null;
    state.notice = null;
    renderBody();
    try {
      let result = await access.prepare(input);
      const recent = result.status === 'prepared' ? access.receiptKeyForPlan(result.request.planFingerprint) : null;
      // 若重开后重新确认了同一计划，取回待核请求号，而不是为重试生成第二笔提交。
      if (result.status === 'prepared' && recent) {
        result = await access.prepare({ ...input, requestId: recent.requestId });
      }
      if (closed) return;
      if (result.status !== 'prepared') {
        applyCommitResult(result);
      } else {
        prepared = result.request;
        reviewed = result.summary;
        state.step = 5;
      }
    } catch {
      if (!closed) state.notice = '准备提交时发生异常，库存尚未写入。请重新核对预览。';
    } finally {
      busy = false;
      if (!closed) renderAll();
    }
  }

  async function commit(): Promise<void> {
    if (busy || !prepared || outcome || !access.canWrite) return;
    const request = prepared;
    busy = true;
    commitError = null;
    state.notice = null;
    renderBody();
    try {
      let result = await access.getReceipt(request.requestId, request.planFingerprint);
      if (closed) return;
      if (result === null) {
        writeStarted = true;
        result = await access.commit(request);
      }
      if (!closed) applyCommitResult(result);
    } catch (error) {
      if (!closed) state.notice = error instanceof Error ? error.message : '尚未确认提交结果，请用原请求查询回执。';
    } finally {
      busy = false;
      if (!closed) renderAll();
    }
  }

  async function recoverReceipt(): Promise<void> {
    const key = prepared ?? access.latestReceiptKey();
    if (!key || busy) return;
    busy = true;
    state.notice = null;
    commitError = null;
    renderBody();
    try {
      const result = await access.getReceipt(key.requestId, key.planFingerprint);
      if (closed) return;
      if (result === null) {
        state.notice = '暂未查询到这笔请求的已提交回执。可重试核对，或重新确认同一计划以复用原请求号。请求号 ' + key.requestId;
      } else {
        applyCommitResult(result);
      }
    } catch {
      if (!closed) state.notice = '无法读取回执。保留原请求号，稍后重试查询。';
    } finally {
      busy = false;
      if (!closed) {
        renderAll();
        if (outcome && mode === 'quick') void loadPostImportHealth();
      }
    }
  }

  const goNext = (): void => {
    if (busy) return;
    if (outcome || state.step === 5) { close(); return; }
    const problem = canAdvance();
    if (problem) {
      state.footNote = problem;
      renderFoot();
      return;
    }
    if (state.step === 3) {
      state.step = 4;
      void runPreview();
    } else if (state.step === 4) {
      void prepareCommit();
    } else {
      state.step = (state.step + 1) as StepNumber;
      renderAll();
    }
  };

  const goPrev = (): void => {
    if (busy || outcome || state.step <= 1) return;
    const before = state.step;
    state.step = (state.step - 1) as StepNumber;
    if (before === 4) invalidatePreview();
    prepared = null;
    reviewed = null;
    commitError = null;
    state.notice = null;
    renderAll();
  };

  const updateSheet = (sheetId: string, patch: Partial<SheetState>): SheetState | null => {
    const item = state.sheets.find(entry => entry.sheet.sheetId === sheetId);
    if (!item) return null;
    Object.assign(item, patch);
    return item;
  };

  function onClick(event: MouseEvent): void {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const actionEl = target.closest<HTMLElement>('[data-action]');
    const action = actionEl?.dataset.action;
    if (action === 'close' || action === 'cancel' || action === 'quick-done') {
      close();
      return;
    }
    if (busy) return;
    if (action === 'switch-detailed') { switchMode('detailed'); return; }
    if (action === 'switch-quick') { switchMode('quick'); return; }
    if (action === 'quick-commit') { void quickCommit(); return; }
    if (action === 'quick-catalog-match') { void quickCatalogMatch(); return; }
    if (action === 'quick-catalog-apply') { void quickCatalogApply(); return; }
    if (action === 'quick-copy-prompt') { void quickCopyPrompt(); return; }
    if (action === 'quick-ai-parse') { quickAiParse(); return; }
    if (action === 'quick-ai-apply') { void quickAiApply(); return; }
    if (action === 'commit') { void commit(); return; }
    if (action === 'recover-receipt') { void recoverReceipt(); return; }
    if (action === 'refresh-preview') { void runPreview(); return; }
    if (action === 'batch-unlinked' || action === 'batch-skip-blocked') {
      for (const key of visibleRows) {
        const row = previewRows.get(key);
        if (!row || decisions.has(key)) continue;
        const choice = action === 'batch-unlinked' && row.status === 'ready' && !row.duplicateMatches.length ? 'leave-unlinked'
          : action === 'batch-skip-blocked' && row.status === 'blocked' ? 'skip' : null;
        const decision = choice ? confirmRowDecision(row, choice) : undefined;
        if (decision) decisions.set(key, decision);
      }
      commitError = null;
      renderBody();
      return;
    }
    if (action === 'prev') {
      goPrev();
      return;
    }
    if (action === 'next') {
      goNext();
      return;
    }
    if (action === 'pick-file') {
      dialogEl.querySelector<HTMLInputElement>('#wizard-file')?.click();
      return;
    }
    if (action === 'cancel-parse') {
      abortController?.abort();
      state.parseStatus = 'cancelled';
      state.parseNote = '解析已取消，未保留任何中间结果。';
      renderAll();
      return;
    }
    if (action === 'restore-mapping') {
      const item = state.sheets.find(entry => entry.sheet.sheetId === state.activeSheetId);
      if (item) {
        item.mapping = defaultMapping(item.sheet, item.headerRow);
        item.mappingTouched = false;
        invalidatePreview();
        renderAll();
      }
      return;
    }
    if (action === 'clear-mapping') {
      const item = state.sheets.find(entry => entry.sheet.sheetId === state.activeSheetId);
      if (item) {
        item.mapping = { ...item.mapping, columns: [] };
        item.mappingTouched = true;
        invalidatePreview();
        renderAll();
      }
      return;
    }
    if (action === 'toggle-samples') {
      state.showSamples = !state.showSamples;
      renderBody();
      return;
    }
    const sheetTab = target.closest<HTMLElement>('[data-sheet-tab]');
    if (sheetTab?.dataset.sheetTab) {
      state.activeSheetId = sheetTab.dataset.sheetTab;
      renderBody();
      return;
    }
    const filterEl = target.closest<HTMLElement>('[data-filter]');
    if (filterEl?.dataset.filter) {
      state.filter = filterEl.dataset.filter as FilterKind;
      state.page = 1;
      state.openRowKey = null;
      renderBody();
      return;
    }
    const pageEl = target.closest<HTMLElement>('[data-page]');
    if (pageEl?.dataset.page) {
      state.page += pageEl.dataset.page === 'next' ? 1 : -1;
      state.openRowKey = null;
      renderBody();
      return;
    }
    const expandEl = target.closest<HTMLElement>('[data-expand]');
    if (expandEl?.dataset.expand) {
      const key = expandEl.dataset.expand;
      state.openRowKey = state.openRowKey === key ? null : key;
      renderBody();
      const restored = Array.from(dialogEl.querySelectorAll<HTMLElement>('[data-expand]')).find(button => button.dataset.expand === key);
      restored?.focus({ preventScroll: true });
      return;
    }
    const useName = target.closest<HTMLElement>('[data-use-sheet-name]');
    if (useName?.dataset.useSheetName) {
      const item = state.sheets.find(entry => entry.sheet.sheetId === useName.dataset.useSheetName);
      if (item) {
        item.locationText = item.sheet.sheetName ?? '';
        item.locationConfirmed = false;
        invalidatePreview();
        renderBody();
      }
    }
  }

  function onChange(event: Event): void {
    const target = event.target;
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return;
    if (busy) return;
    if (target instanceof HTMLSelectElement && 'encoding' in target.dataset) {
      if (target.value === 'utf-8' || target.value === 'gbk' || target.value === 'gb18030') {
        csvEncoding = target.value;
        if (lastFile && extensionOf(lastFile.name) === '.csv') void parseFile(lastFile);
      }
      return;
    }
    if (target instanceof HTMLSelectElement && target.dataset.rowChoice) {
      const key = target.dataset.rowChoice;
      const row = previewRows.get(key);
      const decision = row ? confirmRowDecision(row, target.value) : undefined;
      if (decision) decisions.set(key, decision);
      else decisions.delete(key);
      commitError = null;
      renderBody();
      for (const select of dialogEl.querySelectorAll<HTMLSelectElement>('[data-row-choice]')) {
        if (select.dataset.rowChoice === key) { select.focus(); break; }
      }
      return;
    }
    if (target instanceof HTMLInputElement && (target.dataset.rowAck || target.dataset.rowReason)) {
      const key = target.dataset.rowAck ?? target.dataset.rowReason ?? '';
      const decision = decisions.get(key);
      const row = previewRows.get(key);
      if (decision?.action === 'create-item' && row) {
        if (target.dataset.rowAck) {
          decisions.set(key, { ...decision, acknowledgedIssueCodes: target.checked
            ? [...new Set(row.issues.filter(issue => issue.severity !== 'info').map(issue => issue.code))] : [] });
        } else {
          const { independentBottleReason: _previous, ...base } = decision;
          const reason = target.value.trim();
          decisions.set(key, reason ? { ...base, independentBottleReason: reason } : base);
        }
        commitError = null;
      }
      return;
    }
    if (target instanceof HTMLInputElement && target.type === 'file') {
      const file = target.files?.[0];
      if (file) void parseFile(file);
      return;
    }
    if (target instanceof HTMLInputElement && 'quickSkipDup' in target.dataset) {
      quickSkipDuplicates = target.checked;
      if (state.preview) quickPlan = analyzeQuickPreview(state.preview, quickSkipDuplicates);
      renderBody();
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.sheet) {
      const sheetId = target.dataset.sheet;
      updateSheet(sheetId, { selected: target.checked });
      if (target.checked) state.activeSheetId = sheetId;
      invalidatePreview();
      renderBody();
      if (mode === 'quick' && !selectionProblem() && !mappingConflict()) void runPreview();
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.header) {
      const sheetId = target.dataset.header;
      const value = Number.parseInt(target.value, 10);
      const item = state.sheets.find(entry => entry.sheet.sheetId === sheetId);
      if (item && Number.isInteger(value)) {
        item.headerRow = value;
        item.firstDataRow = Math.max(item.firstDataRow, value + 1);
        item.mapping = mode === 'quick' ? buildQuickMapping(item.sheet, value) : defaultMapping(item.sheet, value);
        invalidatePreview();
        state.notice = '表头行已更改，映射已按新表头重新推荐。';
        renderBody();
        if (mode === 'quick' && !selectionProblem() && !mappingConflict()) void runPreview();
      }
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.firstRow !== undefined) {
      const sheetId = target.dataset.firstRow;
      const value = Number.parseInt(target.value, 10);
      if (Number.isInteger(value)) {
        updateSheet(sheetId, { firstDataRow: value });
        invalidatePreview();
        renderBody();
      }
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.location !== undefined) {
      updateSheet(target.dataset.location, { locationText: target.value, locationConfirmed: false });
      const checkbox = dialogEl.querySelector<HTMLInputElement>(`[data-confirm-location="${CSS.escape(target.dataset.location)}"]`);
      if (checkbox) checkbox.checked = false;
      invalidatePreview();
      state.footNote = canAdvance();
      renderFoot();
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.confirmLocation) {
      updateSheet(target.dataset.confirmLocation, { locationConfirmed: target.checked });
      invalidatePreview();
      state.footNote = canAdvance();
      renderFoot();
      return;
    }
    if (target instanceof HTMLInputElement && target.dataset.laboratory) {
      updateSheet(target.dataset.laboratory, { laboratoryId: target.value });
      invalidatePreview();
      return;
    }
    if (target instanceof HTMLSelectElement && target.dataset.map) {
      const [sheetId, columnText] = target.dataset.map.split(':');
      const columnIndex = Number.parseInt(columnText ?? '', 10);
      const item = state.sheets.find(entry => entry.sheet.sheetId === sheetId);
      if (item && Number.isInteger(columnIndex)) {
        const nextTarget = target.value === '' ? null : target.value as ImportField;
        const columns = item.mapping.columns.filter(column => column.columnIndex !== columnIndex);
        if (nextTarget) columns.push({ target: nextTarget, columnIndex });
        item.mapping = { ...item.mapping, columns };
        item.mappingTouched = true;
        invalidatePreview();
        renderBody();
        if (mode === 'quick' && !selectionProblem() && !mappingConflict()) void runPreview();
      }
      return;
    }
    const unitSheet = target.dataset.mwUnit ?? target.dataset.densityUnit ?? target.dataset.purityScale;
    if (unitSheet) {
      const item = state.sheets.find(entry => entry.sheet.sheetId === unitSheet);
      if (item) {
        if (target.dataset.mwUnit && target instanceof HTMLInputElement) {
          item.mapping = { ...item.mapping, averageMolarMassUnit: target.checked ? 'g/mol' : null };
        } else if (target.dataset.densityUnit && target instanceof HTMLInputElement) {
          item.mapping = { ...item.mapping, densityUnit: target.checked ? 'g/mL' : null };
        } else {
          item.mapping = { ...item.mapping, purityScale: target.value === 'percent' || target.value === 'fraction' ? target.value : null };
        }
        invalidatePreview();
        if (mode === 'quick' && !selectionProblem() && !mappingConflict()) void runPreview();
      }
      return;
    }
    if (target instanceof HTMLSelectElement && target.dataset.purityKind) {
      const sheetId = target.dataset.purityKind;
      const item = state.sheets.find(entry => entry.sheet.sheetId === sheetId);
      if (item) {
        item.mapping = { ...item.mapping, purityKind: target.value as FieldMapping['purityKind'] };
        invalidatePreview();
        renderBody();
      }
    }
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== 'Tab') return;
    const focusable = Array.from(dialogEl.querySelectorAll<HTMLElement>(
      'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
    )).filter(element => element.offsetParent !== null || element === document.activeElement);
    if (focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (!first || !last) return;
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  const stopWatchingInventory = access.watchChanges(() => { void checkRevision(); });
  const revisionTimer = window.setInterval(() => { void checkRevision(); }, 1250);
  window.addEventListener('focus', checkRevision);
  document.addEventListener('visibilitychange', checkRevision);
  dialogEl.addEventListener('click', onClick);
  dialogEl.addEventListener('change', onChange);
  dialogEl.addEventListener('input', (event) => {
    const target = event.target;
    if (target instanceof HTMLTextAreaElement && 'quickAiPaste' in target.dataset) {
      quickAiPasteText = target.value;
      quickAiParsed = null;
      dialogEl.querySelector('[data-ai-preview]')?.remove();
    }
  });
  dialogEl.addEventListener('toggle', (event) => {
    const target = event.target;
    if (target instanceof HTMLDetailsElement && 'quickMapping' in target.dataset) {
      quickMappingOpen = target.open;
    }
  }, true);
  dialogEl.addEventListener('keydown', onKeyDown);
  dialogEl.addEventListener('dragover', (event) => {
    const zone = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dropzone]') : null;
    if (!zone || (mode === 'detailed' && state.step !== 1) || (mode === 'quick' && outcome !== null) || busy) return;
    event.preventDefault();
    zone.classList.add('is-dragover');
  });
  dialogEl.addEventListener('dragleave', (event) => {
    const zone = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dropzone]') : null;
    if (zone && !zone.contains(event.relatedTarget as Node | null)) zone.classList.remove('is-dragover');
  });
  dialogEl.addEventListener('drop', (event) => {
    const zone = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-dropzone]') : null;
    if (!zone || (mode === 'detailed' && state.step !== 1) || (mode === 'quick' && outcome !== null) || busy) return;
    event.preventDefault();
    zone.classList.remove('is-dragover');
    const file = event.dataTransfer?.files?.[0];
    if (file) void parseFile(file);
  });
  renderAll();
}
