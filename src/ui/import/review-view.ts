import type { Compound } from '../../chemistry/types';
import type { ImportCommitFailure, ImportCommitReceipt } from '../../import/commit-types';
import type { CompoundIdentity, ImportDecision, ImportPreviewRow } from '../../import/preview-types';
import { escapeHtml } from './field-labels';

function decisionChoice(decision: ImportDecision | undefined): string {
  if (!decision) return '';
  if (decision.action === 'skip') return 'skip';
  return decision.compound.action === 'link-existing' ? 'link:' + decision.compound.compoundId : decision.compound.action;
}

export function decisionLabel(decision: ImportDecision | undefined, compounds: ReadonlyMap<string, Compound>): string {
  if (!decision) return '待选择';
  if (decision.action === 'skip') return '跳过';
  switch (decision.compound.action) {
    case 'create-compound': return '新建化合物及库存瓶';
    case 'leave-unlinked': return '新增未关联库存瓶';
    case 'link-existing': return '关联 · ' + (compounds.get(decision.compound.compoundId)?.preferredName ?? decision.compound.compoundId);
  }
}

export function confirmRowDecision(row: ImportPreviewRow, choice: string): ImportDecision | undefined {
  if (choice === 'skip') return { rowKey: row.rowKey, action: 'skip' };
  if (row.status === 'blocked') return undefined;
  if (choice === 'create-compound' && row.compoundCandidate) {
    const { preferredName, nameZh, nameEn, aliases, cas, averageMolarMass, chemicalForm } = row.compoundCandidate;
    const identity: CompoundIdentity = {
      preferredName,
      nameZh: nameZh ?? null,
      nameEn: nameEn ?? null,
      aliases,
      cas: cas ?? null,
      averageMolarMass: averageMolarMass ?? null,
      chemicalForm,
    };
    return { rowKey: row.rowKey, action: 'create-item', compound: { action: 'create-compound', identity }, acknowledgedIssueCodes: [] };
  }
  if (choice === 'leave-unlinked') {
    return { rowKey: row.rowKey, action: 'create-item', compound: { action: 'leave-unlinked' }, acknowledgedIssueCodes: [] };
  }
  const compoundId = choice.startsWith('link:') ? choice.slice(5) : '';
  const match = row.compoundMatches.find((candidate) => candidate.compoundId === compoundId);
  if (match) return { rowKey: row.rowKey, action: 'create-item', compound: { action: 'link-existing', compoundId }, acknowledgedIssueCodes: [] };
  return undefined;
}

export function renderRowDecision(row: ImportPreviewRow, saved: ImportDecision | undefined, compounds: ReadonlyMap<string, Compound>): string {
  const key = escapeHtml(row.rowKey), current = decisionChoice(saved);
  const option = (value: string, text: string) => `<option value="${escapeHtml(value)}"${value === current ? ' selected' : ''}>${escapeHtml(text)}</option>`;
  const choices = [option('', '请选择处理决定…'), option('skip', '跳过本行')];
  if (row.status !== 'blocked') {
    if (row.compoundCandidate) {
      const candidate = row.compoundCandidate;
      choices.push(option('create-compound', '新建化合物和库存瓶 · ' + candidate.preferredName + ' · ' + (candidate.cas ?? 'CAS 未知')));
    }
    for (const match of row.compoundMatches) {
      const compound = compounds.get(match.compoundId);
      const reason = match.reasons.map((item) => ({ name: '名称', cas: 'CAS', 'near-mw': '近似 MW' })[item]).join('、');
      const conflicts = match.conflicts.map((item) => ({ cas: 'CAS', 'salt-form': '盐型', hydration: '水合态', 'molar-mass': '摩尔质量' })[item]).join('、');
      choices.push(
        option(
          'link:' + match.compoundId,
          '关联现有 · ' + (compound?.preferredName ?? match.compoundId) + ' · ' + (compound?.cas ?? 'CAS 未知') + ' · ' + reason + (conflicts ? ' · 冲突：' + conflicts : ''),
        ),
      );
    }
    choices.push(option('leave-unlinked', '保留未关联，新增库存瓶'));
  }
  const issues = [...new Set(row.issues.filter((issue) => issue.severity !== 'info').map((issue) => issue.code))];
  const create = saved?.action === 'create-item' ? saved : null;
  const hasSecondary = Boolean((create && issues.length) || (create && row.duplicateMatches.length));

  return `<div class="import-review">
    <div class="import-review-row">
      <label class="field-inline"><span>处理决定</span>
        <select class="select" data-row-choice="${key}">${choices.join('')}</select>
      </label>
      ${saved ? '<span class="badge badge--ok">已记录决定</span>' : '<span class="badge badge--neutral">待决定</span>'}
    </div>
    ${row.status === 'blocked' ? '<p class="wizard-hint">本行存在阻塞性问题，无法写入。可选择跳过，或返回修改映射与表头配置后重新预览。</p>' : ''}
    ${
      hasSecondary
        ? `<div class="import-review-row">
            ${
              create && issues.length
                ? `<label class="field-inline"><input type="checkbox" data-row-ack="${key}" ${issues.every((code) => create.acknowledgedIssueCodes.includes(code)) ? 'checked' : ''}><span>确认本行列出的警告和复核项</span></label>`
                : ''
            }
            ${
              create && row.duplicateMatches.length
                ? `<label class="field-inline"><span>作为独立库存瓶保留的原因</span>
                    <input class="text-input" type="text" data-row-reason="${key}" maxlength="512" value="${escapeHtml(create.independentBottleReason)}" placeholder="例如已核对为不同瓶">
                  </label>`
                : ''
            }
          </div>`
        : ''
    }
  </div>`;
}

export function renderImportReceipt(receipt: ImportCommitReceipt, isolated: boolean): string {
  const { counts } = receipt;
  const problems = receipt.issues.filter((issue) => issue.severity !== 'info');
  const title = receipt.status === 'already-imported' ? '已恢复原提交回执' : isolated ? '测试库存已提交' : '库存已提交';
  const stat = (label: string, value: number) => `<div class="stat"><span class="stat-value">${value}</span><span class="stat-label">${escapeHtml(label)}</span></div>`;

  return `<section class="import-receipt" role="status">
    <div class="import-receipt-head">
      <h3 class="step-title" tabindex="-1">${title}</h3>
      <span class="badge badge--ok">库存修订 ${receipt.inventoryRevisionBefore} → ${receipt.inventoryRevisionAfter}</span>
    </div>
    <p>新增 ${counts.compounds} 个化合物、${counts.items} 瓶库存、${counts.origins} 条来源；跳过 ${counts.skipped} 行。</p>
    <div class="summary-grid">
      ${stat('新增化合物', counts.compounds)}
      ${stat('新增库存瓶', counts.items)}
      ${stat('原始来源', counts.origins)}
      ${stat('跳过行数', counts.skipped)}
    </div>
    <div class="confirm-note">
      <p><span>请求号</span> <code>${escapeHtml(receipt.requestId)}</code></p>
      <p><span>批次号</span> <code>${escapeHtml(receipt.batchId)}</code></p>
      <p><span>计划指纹</span> <code>${escapeHtml(receipt.planFingerprint)}</code></p>
    </div>
    ${
      problems.length
        ? `<details><summary>${problems.length} 条警告、复核或已跳过的问题</summary><ul>${problems
            .slice(0, 10)
            .map(
              (issue) =>
                `<li>${escapeHtml(issue.source.sheetName ?? 'CSV 数据')} · 第 ${issue.source.rowNumber ?? '—'} 行${issue.columnIndex === null ? '' : ' · 第 ' + issue.columnIndex + ' 列'} · ${escapeHtml(issue.message)}</li>`,
            )
            .join('')}</ul>${problems.length > 10 ? '<p>此处显示前 10 条，批次保留完整记录。</p>' : ''}</details>`
        : ''
    }
  </section>`;
}

export function renderImportFailure(result: ImportCommitFailure): string {
  const guidance =
    result.status === 'stale-preview' || ['decision-required', 'invalid-reference', 'invalid-confirmation'].includes(result.code)
      ? '返回预览，更新库存比对与人工决定后再继续。'
      : '请用原请求号查询回执。确认尚未提交后，可按同一计划重试。';
  return `<section class="wizard-notice" role="alert">
    <p><strong>${escapeHtml(result.message)}</strong> <code>${escapeHtml(result.code)}</code></p>
    <p>${escapeHtml(guidance)}</p>
    ${
      result.issues.length
        ? `<ul>${result.issues
            .slice(0, 8)
            .map(
              (issue) =>
                `<li>${escapeHtml(issue.source.sheetName ?? 'CSV 数据')} · 第 ${issue.source.rowNumber ?? '—'} 行${issue.columnIndex === null ? '' : ' · 第 ' + issue.columnIndex + ' 列'} · ${escapeHtml(issue.message)}</li>`,
            )
            .join('')}</ul>`
        : ''
    }
  </section>`;
}
