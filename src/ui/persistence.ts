import { initWorkbench } from './app';
import { LAYOUT_STORAGE_KEY, reloadLayoutFromStorage, restoreLayout, restoreReaction, setLayoutWritable, state, subscribe } from './model';
import { PREFERENCES_KEY, preferences, reloadPreferencesFromStorage, restorePreferences, setPreferencesWritable } from './preferences';
import { DraftAutosave, indexedDbStore, loadReactionDraft } from '../storage/reaction-draft';
import { RecoveryReplayError } from '../storage/restore-marker';
import { parseReactionDraft, type DraftStore, type ReactionDraft, type SaveState } from '../storage/reaction-draft';
import { commitBackup, createBackup } from '../storage/backup';
import { encodeFullBackup } from '../storage/full-backup';
import { createFullBackupStorage } from '../storage/full-backup-storage';
import { mountBackup } from './backup';
import { inventoryWritesAllowed, openImportAccess, workbenchDatabaseName } from './import/access';
import { announceInventoryChange, monitorInventoryRevision } from './inventory-events';
import { mountInventoryManagement } from './inventory-management';
import { workspaceRepository } from '../storage/workspace-storage';
import { mountProjectPanel } from './project-panel';
import { DEFAULT_PROJECT, reactionRecord, type WorkspaceSnapshot } from '../history/workspace';
import type { RouteSave } from '../storage/route-evidence';

/** 一个来源只允许一个自动保存编辑页；其他页仍可查看/编辑内存，但明确禁止写入。 */
export function startWorkbench(): void {
  const shell = document.querySelector<HTMLElement>('.app-shell')!;
  shell.inert = true;
  const show = (status: SaveState, detail?: string) => {
    const element = document.getElementById('save-status')!;
    const fullText = ({ dirty: '存在未保存修改', saving: '正在保存', saved: '已保存', failed: '保存失败' })[status] + (detail ? `：${detail}` : '');
    element.textContent = fullText;
    element.dataset.state = status;
    element.title = detail
      ? `${fullText}\n数据仅保存在本浏览器当前来源；浏览器清理可能删除数据，请定期导出JSON备份。`
      : '数据仅保存在本浏览器当前来源；浏览器清理可能删除数据，请定期导出JSON备份。';
  };
  async function boot(writable: boolean): Promise<void> {
    let autosave: DraftAutosave | null = null;
    let store: DraftStore | null = null, paused = false;
    let readonlyDirty = false;
    const lockBanner = document.getElementById('readonly-lock-banner');
    const retryButton = document.getElementById('btn-readonly-retry');
    if (lockBanner) lockBanner.hidden = writable;
    if (retryButton) retryButton.onclick = () => window.location.reload();
    let revision = 0;
    let reactionId: string = crypto.randomUUID();
    const databaseName = workbenchDatabaseName();
    const repository = workspaceRepository(window.indexedDB, databaseName);
    let workspace: WorkspaceSnapshot | null = null, scheduled: ReactionDraft | null = null;
    let renderPanel: (snapshot: WorkspaceSnapshot | null) => void = () => {};
    const capture = (atRevision: number): ReactionDraft => ({
      schemaVersion: state.plan?.concentration || state.rows.some(row => row.solution || row.formulaSnapshot) ? 4 : state.plan ? 3 : state.rows.some(row => row.compoundReference) ? 2 : 1,
      ...(state.plan ? { plan: structuredClone(state.plan) } : {}),
      reactionId, reactionName: state.reactionName, reagents: structuredClone(state.rows),
      baselineReagentId: state.baseReagentId, updatedAt: new Date().toISOString(), revision: atRevision,
    });
    function showActive(draft: ReactionDraft): void {
      revision = draft.revision;
      reactionId = draft.reactionId;
      restoreReaction(draft.reactionName, draft.reagents, draft.baselineReagentId, draft.plan ?? null);
      (document.getElementById('reaction-name') as HTMLInputElement).value = state.reactionName;
    }
    const fullStorage = () => createFullBackupStorage(window.indexedDB, databaseName, window.localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
    function auxiliaryWrites(enabled: boolean): void {
      setLayoutWritable(enabled);
      setPreferencesWritable(enabled);
    }
    try {
      if (!writable) {
        workspace = await repository.load();
        const current = workspace?.records.find(row => row.id === workspace?.head.activeId);
        if (current) showActive(current.draft);
        throw new Error('其他页面正在编辑或浏览器不支持编辑锁；本页修改不会保存，请关闭本页后重开');
      }
      store = indexedDbStore(window.indexedDB, databaseName);
      await store.recover?.(window.localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
      reloadLayoutFromStorage();
      // 待同步标记可能刚重放了布局偏好，需要重读已持久化的值。
      reloadPreferencesFromStorage();
      const restored = await loadReactionDraft(store, window.localStorage);
      workspace = await repository.initialize(restored ?? capture(1), restored !== null);
      const active = workspace.records.find(row => row.id === workspace?.head.activeId)!.draft;
      const draft = restored ?? active;
      showActive(draft);
      autosave = new DraftAutosave(store, window.localStorage, (status, detail) => {
        show(status, detail);
        if (status === 'saved' && scheduled && workspace?.head.activeId === scheduled.reactionId) {
          const record = workspace.records.find(row => row.id === workspace?.head.activeId);
          if (record) record.draft = scheduled;
          renderPanel(workspace);
        }
      });
      auxiliaryWrites(true);
      const saver = autosave;
      scheduled = draft;
      saver.changed(draft);
      await saver.flushStrict();
      subscribe(change => {
        if (paused || change.kind !== 'value' && change.kind !== 'structure') return;
        try {
          scheduled = capture(++revision);
          saver.changed(scheduled);
        } catch (error) { saver.invalidate(String(error)); }
      });
    } catch (error) {
      paused = true;
      auxiliaryWrites(false);
      show('failed', error instanceof RecoveryReplayError ? error.message
        : `${error instanceof Error ? error.message : '读取本地数据失败'}；自动写入已停止，原数据未覆盖`);
    }
    function editor() {
      if (!autosave || !store || paused) throw new Error('本页存储未就绪或待恢复同步，请在可保存的编辑页操作');
      return { autosave, store };
    }
    async function applyRecovered(draft: ReactionDraft, warning: string | null): Promise<void> {
      showActive(draft);
      workspace = await repository.load();
      if (warning) show('failed', '数据已恢复，但本地辅助日志同步未完成，自动保存已暂停；建议刷新页面或导出备份留底');
      else { paused = false; auxiliaryWrites(true); show('saved'); }
      renderPanel(workspace);
    }

    function inventoryWriteBlock(): string | null {
      if (!inventoryWritesAllowed()) return '当前地址仅可预览，请改用本机固定地址 http://127.0.0.1:4173 打开以保存库存和路线。';
      if (!autosave || !store || paused) return '当前页面无法安全写入库存。请在可保存的编辑页操作。';
      return null;
    }
    function assertInventoryWritable(): void {
      const block = inventoryWriteBlock();
      if (block) throw new Error(block);
    }
    const routeWriteBlock = () => !inventoryWritesAllowed() ? '当前地址仅可预览，请改用本机固定地址 http://127.0.0.1:4173 打开以保存库存和路线。'
      : !autosave || paused ? '合成路线写入需要持有编辑锁，且当前工作区可保存。' : null;
    function assertRouteWritable() {
      const reason = routeWriteBlock();
      if (reason) throw new Error(reason);
    }
    async function changeWorkspace(change: (snapshot: WorkspaceSnapshot) => void, route?: RouteSave): Promise<string | null> {
      const current = editor();
      paused = true;
      shell.inert = true;
      let safe = true;
      try {
        await current.autosave.flushStrict();
        const saved = parseReactionDraft(await current.store.read());
        if (saved.reactionId !== reactionId || saved.revision !== revision) throw new Error('当前草稿已被修改，请重新打开');
        const result = await repository.mutate(saved, change, route);
        workspace = result.next;
        if (result.switched) {
          safe = false;
          showActive(result.active);
          try { await current.store.recover!(window.localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY); }
          catch (error) {
            auxiliaryWrites(false);
            show('failed', '反应已切换，恢复日志待同步。请重新打开页面。');
            return String(error);
          }
          scheduled = result.active;
          safe = true;
        }
        show('saved');
        return null;
      } catch (error) {
        if (!safe) { auxiliaryWrites(false); show('failed', '反应已切换，恢复日志待同步。请重新打开页面。'); }
        throw error;
      } finally {
        paused = !safe;
        shell.inert = false;
        renderPanel(workspace);
      }
    }
    initWorkbench(inventoryWriteBlock, () => !autosave || paused);
    renderPanel = mountProjectPanel({
      blocked: () => !autosave || paused,
      savedSnapshot: async () => {
        await editor().autosave.flushStrict();
        const saved = await repository.load();
        if (!saved) throw new Error('没有已保存的项目工作区');
        return saved;
      },
      compounds: async () => (await openImportAccess().getSnapshot()).compounds,
      routeWriteBlock,
      loadRoute: repository.loadRoute,
      changeRoutes: async (change, route) => {
        assertRouteWritable();
        const warning = await changeWorkspace(change, route);
        if (warning) throw new Error(warning);
      },
      change: async change => {
        const warning = await changeWorkspace(change);
        if (warning) throw new Error(warning);
      },
    });
    renderPanel(workspace);
    monitorInventoryRevision(databaseName, openImportAccess().getInventoryRevision);
    mountInventoryManagement(databaseName, assertInventoryWritable, inventoryWriteBlock);
    mountBackup({
      routeWriteBlock,
      fullRestoreBlock: () => {
        if (!inventoryWritesAllowed()) return '当前地址仅可预览，请改用本机固定地址 http://127.0.0.1:4173 打开以执行完整恢复。';
        return inventoryWriteBlock();
      },
      exportReaction: async () => {
        await autosave?.flush();
        const latest = await repository.load();
        const experiment = latest?.records.find(row => row.id === reactionId)?.experiment;
        return createBackup(capture(Math.max(1, revision)), state.layout, undefined, experiment);
      },
      exportFull: async () => {
        await editor().autosave.flushStrict();
        const { draft, inventory, workspace: savedWorkspace, routes } = await fullStorage().snapshot();
        return encodeFullBackup({
          reaction: draft ?? capture(1), layout: state.layout, preferences: preferences(), inventory,
          ...(savedWorkspace ? { workspace: savedWorkspace } : {}), ...(routes.length ? { routes } : {}),
        });
      },
      previewFull: () => fullStorage().preview(),
      restoreReaction: async backup => {
        if (backup.formatVersion === 8 || backup.formatVersion === 10) {
          if (backup.formatVersion === 10) assertRouteWritable();
          return changeWorkspace(data => {
            const now = new Date().toISOString();
            const draft = { ...backup.data.reaction, reactionId: crypto.randomUUID(), revision: 1, updatedAt: now };
            const record = reactionRecord(draft, { projectId: DEFAULT_PROJECT, seriesId: null }, now);
            if (backup.data.experiment) record.experiment = structuredClone(backup.data.experiment);
            data.records.push(record);
            data.head.activeId = draft.reactionId;
          });
        }
        const active = editor();
        paused = true;
        auxiliaryWrites(false);
        let committed = false;
        try {
          if (revision === Number.MAX_SAFE_INTEGER) throw new Error('草稿修订号已达到上限');
          const incoming = { ...backup, data: { ...backup.data, reaction: { ...backup.data.reaction, reactionId } } };
          const result = await commitBackup(incoming, revision + 1, active.store, active.autosave, window.localStorage, LAYOUT_STORAGE_KEY);
          committed = true;
          if (backup.data.layout) restoreLayout(backup.data.layout);
          await applyRecovered(result.draft, result.synchronizationError);
          return result.synchronizationError;
        } finally {
          if (!committed) { paused = false; auxiliaryWrites(true); }
        }
      },
      restoreFull: async (backup, current) => {
        assertInventoryWritable();
        const active = editor();
        paused = true;
        auxiliaryWrites(false);
        let committed = false;
        try {
          await active.autosave.flushStrict();
          const result = await fullStorage().replace(backup.data, current);
          committed = true;
          let warning: string | null = null;
          try {
            await active.store.recover!(window.localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
          } catch (error) { warning = String(error); }
          restoreLayout(backup.data.layout);
          restorePreferences(backup.data.preferences);
          await applyRecovered(result.draft, warning);
          announceInventoryChange(databaseName, result.inventoryRevision);
          return { inventoryRevision: result.inventoryRevision, warning };
        } finally {
          if (!committed) { paused = false; auxiliaryWrites(true); }
        }
      },
    });
    shell.inert = false;
    if (!writable) {
      subscribe(change => {
        if (change.kind === 'value' || change.kind === 'structure') readonlyDirty = true;
      });
    }
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void autosave?.flush(); });
    window.addEventListener('pagehide', () => { void autosave?.flush(); });
    window.addEventListener('beforeunload', event => {
      if ((autosave && !autosave.closeSafe) || (!writable && readonlyDirty)) {
        event.preventDefault();
        event.returnValue = '';
      }
    });
  }
  let entered = false;
  try {
    if (!navigator.locks) { void boot(false); return; }
    void navigator.locks.request('labstoich.current-reaction.editor', { ifAvailable: true }, async lock => {
      entered = true;
      await boot(lock !== null);
      if (lock) await new Promise<void>(() => { /* 浏览器关闭文档时释放锁。 */ });
    }).catch(() => {
      if (!entered) void boot(false);
      else { show('failed', '本地编辑锁不可用，请重新打开页面'); shell.inert = false; }
    });
  } catch { void boot(false); }
}
