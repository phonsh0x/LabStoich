import { backupFilename, MAX_BACKUP_BYTES, type BackupFile } from '../storage/backup';
import { MAX_FULL_BACKUP_BYTES, parseWorkbenchBackup, type FullBackupFile } from '../storage/full-backup';
import { countBackupInventory, type InventoryCounts, type RestorePreview } from '../storage/full-backup-storage';
import { setMessage } from './model';

export interface BackupActions {
  fullRestoreBlock(): string | null;
  routeWriteBlock(): string | null;
  exportReaction(): Promise<BackupFile>;
  exportFull(): Promise<{ createdAt: string; json: string }>;
  previewFull(): Promise<RestorePreview>;
  restoreReaction(backup: BackupFile): Promise<string | null>;
  restoreFull(backup: FullBackupFile, current: RestorePreview): Promise<{ inventoryRevision: number; warning: string | null }>;
}

type Selected =
  | { version: 1; backup: BackupFile }
  | { version: 2; backup: FullBackupFile; current: RestorePreview };

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
function esc(value: string | number | null | undefined): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESCAPES[ch] ?? ch);
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatLocalTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`;
}

function inventorySummary(counts: InventoryCounts): string {
  return `${counts.compounds} 个化合物 · ${counts.inventoryItems} 瓶 · ${counts.importOrigins} 条来源 · ${counts.densityReferences} 条密度参考 · ${counts.inventoryDensityBindings} 条密度绑定 · ${counts.importBatches} 个导入批次 · ${counts.receipts} 份正式回执`;
}

function kpiCard(label: string, value: string | number, accent = false): string {
  return `<div class="ls-kpi-card">
    <span class="ls-kpi-label">${esc(label)}</span>
    <span class="ls-kpi-value${accent ? ' ls-kpi-value--accent' : ''}">${esc(value)}</span>
  </div>`;
}

function metaItem(label: string, value: string): string {
  return `<div class="ls-backup-meta-item">
    <span class="ls-backup-meta-label">${esc(label)}</span>
    <span class="ls-backup-meta-val">${esc(value)}</span>
  </div>`;
}

/** 导入文本仅作为文本/输入值渲染。 */
export function mountBackup(actions: BackupActions): void {
  const exportButton = document.getElementById('btn-backup-export') as HTMLButtonElement;
  const fullExportButton = document.getElementById('btn-backup-full-export') as HTMLButtonElement;
  const importButton = document.getElementById('btn-backup-import') as HTMLButtonElement;
  const fileInput = document.getElementById('backup-file') as HTMLInputElement;
  const dialog = document.getElementById('backup-preview') as HTMLDialogElement;
  const kindBadge = document.getElementById('backup-kind-badge');
  const kpis = document.getElementById('backup-kpis');
  const metaHost = document.getElementById('backup-meta');
  const preview = document.getElementById('backup-summary')!;
  const techDetails = document.getElementById('backup-tech-details') as HTMLDetailsElement | null;
  const techBody = document.getElementById('backup-tech-body');
  const footStatus = document.getElementById('backup-foot-status');
  const message = document.getElementById('backup-status')!;
  const execution = document.getElementById('backup-execution')!;
  const problem = document.getElementById('backup-error')!;
  const confirm = document.getElementById('backup-confirm') as HTMLButtonElement;
  const cancel = document.getElementById('backup-cancel') as HTMLButtonElement;
  const closeX = document.getElementById('backup-close-x') as HTMLButtonElement | null;
  const acknowledgement = document.getElementById('backup-ack') as HTMLInputElement;
  const acknowledgementLabel = document.getElementById('backup-ack-label')!;
  const shell = document.querySelector<HTMLElement>('.app-shell')!;
  let selected: Selected | null = null, busy = false;

  function setStatus(text: string, mirrorToMainBar = false): void {
    message.textContent = text;
    message.title = text;
    if (mirrorToMainBar && text) setMessage(text);
  }

  function showError(error: unknown): void {
    const field = error instanceof Error && 'path' in error && typeof error.path === 'string' ? `（${error.path}）` : '';
    const text = `备份操作失败：${error instanceof Error ? error.message : String(error)}${field}`;
    setStatus(text, true);
    if (dialog.open) problem.textContent = text;
  }

  function workbenchBusy(working: boolean): void {
    busy = working;
    fullExportButton.disabled = exportButton.disabled = importButton.disabled = working;
  }

  // 先呈现本阶段状态，再读取或验证大文件。
  const showProgress = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  async function download(full: boolean): Promise<void> {
    if (busy) return;
    workbenchBusy(true);
    shell.inert = true;
    setStatus(full ? '正在读取本地快照并验证完整备份…' : '正在生成反应备份…');
    try {
      await showProgress();
      let createdAt: string, json: string;
      if (full) ({ createdAt, json } = await actions.exportFull());
      else {
        const backup = await actions.exportReaction();
        createdAt = backup.createdAt;
        json = JSON.stringify(backup, null, 2);
      }
      const blob = new Blob([json], { type: 'application/json' });
      if (!full && blob.size > MAX_BACKUP_BYTES) throw new Error('备份超过 10 MiB 限制');
      const url = URL.createObjectURL(blob), link = document.createElement('a');
      link.href = url;
      link.download = backupFilename(createdAt, full);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      link.click();
      setStatus(`已生成${full ? '完整' : '反应'}备份并发起下载，请确认文件已保存。`);
    } catch (e) {
      showError(e);
    } finally {
      shell.inert = false;
      workbenchBusy(false);
    }
  }

  function updateConfirmation(): void {
    confirm.disabled =
      busy ||
      !selected ||
      (selected.version === 2
        ? actions.fullRestoreBlock() !== null || !acknowledgement.checked
        : selected.backup.formatVersion === 10 && actions.routeWriteBlock() !== null);
  }

  fullExportButton.onclick = () => { void download(true); };
  exportButton.onclick = () => { void download(false); };
  importButton.onclick = () => {
    if (!busy) {
      fileInput.value = '';
      fileInput.click();
    }
  };
  acknowledgement.onchange = updateConfirmation;

  fileInput.onchange = async () => {
    const file = fileInput.files?.[0];
    if (!file || busy || dialog.open) return;
    workbenchBusy(true);
    selected = null;
    problem.textContent = execution.textContent = '';
    acknowledgement.checked = false;
    if (techDetails) techDetails.open = false;
    setStatus('正在读取并校验备份文件…');
    try {
      await showProgress();
      if (!file.name.toLowerCase().endsWith('.json')) throw new Error('请选择 JSON 文件');
      if (file.size > MAX_FULL_BACKUP_BYTES) throw new Error('备份超过 64 MiB 限制');
      const json = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
      const backup = await parseWorkbenchBackup(json);
      const full = 'kind' in backup;
      const restoreBlock = full ? actions.fullRestoreBlock() : backup.formatVersion === 10 ? actions.routeWriteBlock() : null;
      acknowledgementLabel.hidden = !full || restoreBlock !== null;
      const standalone = !full && (backup.formatVersion === 8 || backup.formatVersion === 10);
      confirm.textContent = full ? '替换并恢复完整备份' : standalone ? '导入为新反应' : '替换当前反应并恢复';
      cancel.textContent = standalone ? '取消' : '取消，不替换';

      if (kindBadge) {
        kindBadge.textContent = full ? '完整备份' : standalone ? '单反应备份' : '旧版反应备份';
        kindBadge.className = full ? 'badge badge--warn' : 'badge badge--tip';
      }

      const localTime = formatLocalTime(backup.createdAt);
      const reactionTitle = backup.data.reaction.reactionName || '（空名称）';
      const summaryLines: string[] = [];
      const techLines: string[] = [
        `格式版本：v${backup.formatVersion} · 应用版本：${backup.applicationVersion}`,
        `原始时间 (UTC)：${backup.createdAt}`,
        `文件草稿：${reactionTitle}（${backup.data.reaction.reagents.length} 行）`,
      ];

      if (full) {
        setStatus('正在核对当前本地数据…');
        const current = await actions.previewFull();
        const fileCounts = countBackupInventory(backup.data.inventory);
        const rxnCount = backup.data.workspace?.records.length ?? 1;
        const routeCount = backup.data.workspace?.head.routes?.length ?? 0;

        if (kpis) {
          kpis.innerHTML = [
            kpiCard('反应记录', rxnCount, true),
            kpiCard('库存瓶', fileCounts.inventoryItems, true),
            kpiCard('化合物', fileCounts.compounds),
            kpiCard('合成路线', routeCount),
          ].join('');
        }
        if (metaHost) {
          metaHost.innerHTML = [
            metaItem('备份时间（本地）', localTime),
            metaItem('当前草稿', `${reactionTitle} · ${backup.data.reaction.reagents.length} 行`),
          ].join('');
        }

        summaryLines.push(
          backup.data.workspace
            ? `将使用此完整备份替换当前项目、反应、合成路线、模板、布局和全部本地库存（文件含 ${rxnCount} 条反应、${fileCounts.inventoryItems} 瓶库存；当前库存 ${current.inventory.inventoryItems} 瓶、${current.workspaceCount ?? 0} 条反应）。建议先取消并导出当前完整备份。`
            : `将导入文件中的反应到默认项目，并替换当前布局和全部本地库存（文件含 ${fileCounts.inventoryItems} 瓶库存；当前库存 ${current.inventory.inventoryItems} 瓶）。其他项目与反应保留。`,
        );
        if (restoreBlock) summaryLines.push(restoreBlock);

        techLines.push(
          `文件库存（修订 #${backup.data.inventory.inventoryRevision}）：${inventorySummary(fileCounts)}`,
          `当前库存（修订 #${current.inventoryRevision}）：${inventorySummary(current.inventory)}`,
          current.draft ? `当前草稿：${current.draft.reactionName || '（空名称）'}（${current.draft.reagents.length} 行）` : '当前草稿：尚未保存',
        );
        selected = { version: 2, backup, current };
      } else {
        if (kpis) {
          kpis.innerHTML = [
            kpiCard('试剂行数', backup.data.reaction.reagents.length, true),
            kpiCard('备份类型', standalone ? '单反应' : '旧版反应'),
            kpiCard('列布局', backup.data.layout ? '包含' : '不含'),
            kpiCard('恢复方式', standalone ? '新增反应' : '替换当前'),
          ].join('');
        }
        if (metaHost) {
          metaHost.innerHTML = [
            metaItem('备份时间（本地）', localTime),
            metaItem('反应名称', reactionTitle),
          ].join('');
        }
        if (standalone) {
          summaryLines.push('将在默认项目中创建一条独立反应，现有项目、反应、布局与库存原样保留。');
          if (backup.formatVersion === 10) summaryLines.push('保留实验计算快照与路线来源，作为独立实验导入。');
          if (restoreBlock) summaryLines.push(restoreBlock);
        } else {
          summaryLines.push(
            `本旧版反应备份仅替换当前反应${backup.data.layout ? '和随附列布局' : ''}，当前库存保留。覆盖前副本会自动留在本地数据库。`,
          );
        }
        techLines.push(
          `文件大小：${(file.size / 1024).toFixed(1)} KB`,
          backup.data.layout ? '布局信息：包含（恢复时替换当前列布局）' : '布局信息：不包含（保持当前列布局）',
        );
        selected = { version: 1, backup };
      }

      if (footStatus) {
        footStatus.textContent = restoreBlock
          ? '当前地址仅支持预览，不可写入'
          : standalone
            ? '校验完成，确认后将新增为独立反应'
            : '校验完成，尚未修改本地数据';
      }

      preview.dataset.blocked = restoreBlock ? 'true' : 'false';
      preview.textContent = summaryLines.join('\n');
      if (techBody) techBody.textContent = techLines.join('\n');
      dialog.showModal();
      setStatus(standalone ? '单反应备份已验证，请确认后导入为新反应' : '备份已验证，请查看预览；尚未替换数据');
    } catch (e) {
      showError(e);
    } finally {
      workbenchBusy(false);
      updateConfirmation();
    }
  };

  function cancelled(): void {
    selected = null;
    setStatus('已取消恢复，当前数据保持原样');
  }
  const doCancel = () => {
    if (!busy) {
      cancelled();
      dialog.close();
    }
  };
  cancel.onclick = doCancel;
  if (closeX) closeX.onclick = doCancel;
  dialog.addEventListener('cancel', (event) => {
    if (busy) event.preventDefault();
    else cancelled();
  });

  confirm.onclick = async () => {
    updateConfirmation();
    if (!selected || confirm.disabled) return;
    const chosen = selected;
    workbenchBusy(true);
    cancel.disabled = acknowledgement.disabled = true;
    if (closeX) closeX.disabled = true;
    updateConfirmation();
    problem.textContent = '';
    execution.textContent = '正在恢复并核对本地提交…';
    try {
      await showProgress();
      let warning: string | null;
      let success = '备份恢复成功，已重新计算并保存';
      let scope = '反应';
      if (chosen.version === 2) {
        const result = await actions.restoreFull(chosen.backup, chosen.current);
        warning = result.warning;
        scope = '反应与库存';
        success = `完整备份恢复成功（库存修订 #${result.inventoryRevision}），已重新计算并保存`;
      } else warning = await actions.restoreReaction(chosen.backup);
      dialog.close();
      selected = null;
      if (warning) {
        setStatus(`${scope}数据已恢复，但本地辅助日志同步未完成，自动保存已暂停；建议刷新页面或导出备份留底（${warning}）`, true);
      } else {
        setStatus(success);
      }
    } catch (e) {
      showError(e);
    } finally {
      execution.textContent = '';
      cancel.disabled = acknowledgement.disabled = false;
      if (closeX) closeX.disabled = false;
      workbenchBusy(false);
      updateConfirmation();
    }
  };
}
