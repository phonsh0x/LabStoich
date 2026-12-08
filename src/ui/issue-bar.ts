/**
 * 独立底部异常诊断坞（Layer 3 状态栏胶囊 + 向上展开的磨砂诊断抽屉）。
 *
 * 严格只读 calculation.ts 的正式计算结果，不重复任何化学计算或业务校验；
 * 将异常按「阻塞错误 / 估算与核验提示」分组展示，并支持一键聚焦缺失字段。
 */

import { calculateWorkbench, densityFor } from './calculation';
import type { RowCalculation } from './calculation';
import { purityAssumptionText } from './format';
import { state, subscribe } from './model';
import type { ReagentRow } from './model';

const MANUAL_DENSITY_ROUTINE_WARNING = '用户手动提供密度·未核验·未温度修正';

/**
 * 仅保留底栏应亮灯提示的异常口径（如非质量纯度指标、库存密度告警等）；
 * 将「未填纯度默认按 100% 估算」和「手填密度」这类常态估算移出底栏黄灯计数（保留在悬停与右侧详情）。
 */
export function issueBarWarnings(result: RowCalculation): readonly string[] {
  const out: string[] = [];
  if (result.purityAssumption === 'non-mass-indicator' && (result.actualMmol !== null || result.massMg !== null)) {
    const note = purityAssumptionText('non-mass-indicator');
    if (note) out.push(note);
  }
  for (const warning of result.warnings) {
    if (warning === MANUAL_DENSITY_ROUTINE_WARNING) continue;
    out.push(warning);
  }
  return out;
}

export type IssueTargetField = 'mw' | 'eq' | 'density' | 'purity' | 'actual' | 'name';

export interface IssueBarRefs {
  readonly trigger: HTMLButtonElement;
  readonly summaryLabel: HTMLElement;
  readonly drawer: HTMLElement;
  readonly panel: HTMLElement;
}

export interface IssueBarHandle {
  setOpen(open: boolean): void;
  isOpen(): boolean;
}

interface DiagnosticItem {
  readonly rowId: string;
  readonly rowNumber: number;
  readonly name: string;
  readonly severity: 'error' | 'warning';
  readonly message: string;
  readonly field: IssueTargetField;
  readonly actionLabel: string;
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function esc(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

/** 正式核心的错误消息是字段路径，界面上换成可读说法；不改动业务判定。 */
function friendly(message: string): string {
  return message
    .replace(/averageMolarMass\.value/g, '摩尔质量')
    .replace(/\bequivalents\b/g, 'eq（当量）')
    .replace(/\bmolarMass\b/g, '摩尔质量')
    .replace(/densityGPerMl/g, '密度 g/mL')
    .replace(/effectiveAmount/g, '有效量')
    .replace(/：未填写/g, '未填写')
    .replace(/：不是有限数值/g, '不是有效数字');
}

function inferTarget(
  rawMessage: string,
  row: ReagentRow,
  isBaseline: boolean,
  severity: 'error' | 'warning',
): { field: IssueTargetField; actionLabel: string } {
  if (/averageMolarMass|molarMass|摩尔质量/i.test(rawMessage)) {
    return { field: 'mw', actionLabel: '补填摩尔质量' };
  }
  if (/density|密度/i.test(rawMessage)) {
    return { field: 'density', actionLabel: severity === 'warning' ? '核对密度' : '补填密度' };
  }
  if (/purity|纯度|非质量/i.test(rawMessage)) {
    return { field: 'purity', actionLabel: '核对纯度' };
  }
  if (/equivalents|baseEquivalents|当量|\beq\b/i.test(rawMessage)) {
    return { field: 'eq', actionLabel: '补填当量' };
  }
  if (/实际|基准|effectiveAmount|有效量|称量|体积|mass|volume/i.test(rawMessage)) {
    return { field: isBaseline ? 'actual' : 'name', actionLabel: isBaseline ? '填写实际投料' : '定位该行' };
  }
  if (row.mw === null || row.mw <= 0) return { field: 'mw', actionLabel: '补填摩尔质量' };
  if (row.eq === null || row.eq <= 0) return { field: 'eq', actionLabel: '补填当量' };
  if (row.mode === 'volume' && !row.solution && densityFor(row).value === null) {
    return { field: 'density', actionLabel: '补填密度' };
  }
  if (isBaseline && ((row.mode === 'mass' && row.actualMassMg === null) || (row.mode === 'volume' && row.actualVolumeUL === null))) {
    return { field: 'actual', actionLabel: '填写实际投料' };
  }
  return { field: 'name', actionLabel: '定位该行' };
}

function collectDiagnostics(results: ReadonlyMap<string, RowCalculation>): DiagnosticItem[] {
  const items: DiagnosticItem[] = [];
  state.rows.forEach((row, index) => {
    const result = results.get(row.id);
    if (!result) return;
    const isBaseline = row.id === state.baseReagentId;
    const label = row.name.trim() === '' ? '未命名试剂' : row.name.trim();
    if (result.issue) {
      const target = inferTarget(result.issue, row, isBaseline, 'error');
      items.push({
        rowId: row.id,
        rowNumber: index + 1,
        name: label,
        severity: 'error',
        message: friendly(result.issue),
        field: target.field,
        actionLabel: target.actionLabel,
      });
    }
    for (const warning of issueBarWarnings(result)) {
      const target = inferTarget(warning, row, isBaseline, 'warning');
      items.push({
        rowId: row.id,
        rowNumber: index + 1,
        name: label,
        severity: 'warning',
        message: friendly(warning),
        field: target.field,
        actionLabel: target.actionLabel,
      });
    }
  });
  return items;
}

function renderGroup(title: string, kind: 'error' | 'warning', items: readonly DiagnosticItem[]): string {
  if (items.length === 0) return '';
  const rows = items
    .map(
      (item) => `<li class="issue issue--${item.severity}">
        <button type="button" class="issue-button" data-issue-row="${esc(item.rowId)}" data-issue-field="${item.field}">
          <span class="issue-dot" aria-hidden="true"></span>
          <span class="issue-text">
            <span class="issue-row">第 ${item.rowNumber} 行 · ${esc(item.name)}</span>
            <span class="issue-message">${esc(item.message)}</span>
          </span>
          <span class="issue-fix-chip">${esc(item.actionLabel)}</span>
        </button>
      </li>`,
    )
    .join('');
  return `<div class="issue-group issue-group--${kind}">
    <div class="issue-group-title">${esc(title)}（${items.length}）</div>
    <ul class="issue-list">${rows}</ul>
  </div>`;
}

export function mountIssueBar(
  refs: IssueBarRefs,
  onLocate: (rowId: string, field: IssueTargetField) => void,
): IssueBarHandle {
  let open = false;

  function setOpen(next: boolean): void {
    open = next;
    refs.drawer.hidden = !open;
    refs.trigger.setAttribute('aria-expanded', String(open));
  }

  function render(): void {
    const results = calculateWorkbench(state.rows, state.baseReagentId, undefined, state.plan);
    const items = collectDiagnostics(results);
    const errors = items.filter((item) => item.severity === 'error');
    const warnings = items.filter((item) => item.severity === 'warning');

    if (errors.length > 0) {
      refs.trigger.dataset['severity'] = 'error';
      refs.summaryLabel.textContent = warnings.length > 0
        ? `${errors.length} 项阻塞 · ${warnings.length} 条提示 ▴`
        : `${errors.length} 项阻塞错误 ▴`;
    } else if (warnings.length > 0) {
      refs.trigger.dataset['severity'] = 'warn';
      refs.summaryLabel.textContent = `${warnings.length} 条估算提示 ▴`;
    } else {
      refs.trigger.dataset['severity'] = 'ok';
      refs.summaryLabel.textContent = '数据完整';
    }

    const badges = items.length === 0
      ? '<span class="badge badge--ok">数据完整</span>'
      : [
          errors.length > 0 ? `<span class="badge badge--error">${errors.length} 项阻塞</span>` : '',
          warnings.length > 0 ? `<span class="badge badge--warn">${warnings.length} 条提示</span>` : '',
        ].filter(Boolean).join('');

    const body = items.length === 0
      ? '<p class="issue-empty">当前所有试剂均满足计算依据，无阻塞错误或估算提示。</p>'
      : `<div class="issue-groups">
          ${renderGroup('阻塞错误', 'error', errors)}
          ${renderGroup('估算与核验提示', 'warning', warnings)}
        </div>`;

    refs.panel.classList.toggle('is-empty', items.length === 0);
    refs.panel.innerHTML = `<header class="issue-head">
        <h2 class="issue-head-title">异常诊断</h2>
        ${badges}
        <span class="issue-head-note">${items.length > 0 ? '点击条目一键定位缺失字段' : ''}</span>
        <span class="issue-head-spacer"></span>
        <button type="button" class="btn btn--small btn--ghost btn--icon" data-issue-close aria-label="收起异常诊断面板" title="收起（Esc）">
          <svg class="icon" aria-hidden="true"><use href="#i-x"></use></svg>
        </button>
      </header>
      ${body}`;
  }

  refs.trigger.addEventListener('click', () => {
    setOpen(!open);
  });

  refs.panel.addEventListener('click', (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.closest('[data-issue-close]')) {
      setOpen(false);
      refs.trigger.focus();
      return;
    }
    const button = target.closest<HTMLElement>('[data-issue-row]');
    if (!button) return;
    const rowId = button.dataset['issueRow'];
    const field = (button.dataset['issueField'] as IssueTargetField | undefined) ?? 'name';
    if (!rowId) return;
    onLocate(rowId, field);
  });

  subscribe((change) => {
    if (change.kind === 'status') return;
    render();
  });

  setOpen(false);
  render();

  return {
    setOpen,
    isOpen: () => open,
  };
}
