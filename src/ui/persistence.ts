import { initWorkbench } from './app';
import { LAYOUT_STORAGE_KEY, reloadLayoutFromStorage, restoreLayout, restoreReaction, setLayoutWritable, state, subscribe } from './model';
import { PREFERENCES_KEY, preferences, reloadPreferencesFromStorage, restorePreferences, setPreferencesWritable } from './preferences';
import { DraftAutosave, indexedDbStore, loadReactionDraft } from '../storage/reaction-draft';
import { RecoveryReplayError } from '../storage/restore-marker';
import type { DraftStore, ReactionDraft, SaveState } from '../storage/reaction-draft';
import { commitBackup, createBackup } from '../storage/backup';
import { encodeFullBackup } from '../storage/full-backup';
import { createFullBackupStorage } from '../storage/full-backup-storage';
import { mountBackup } from './backup';
import { inventoryWritesAllowed, openImportAccess, workbenchDatabaseName } from './import/access';
import { announceInventoryChange, monitorInventoryRevision } from './inventory-events';
import { mountInventoryManagement } from './inventory-management';

/** 一个来源只允许一个自动保存编辑页；其他页仍可查看/编辑内存，但明确禁止写入。 */
export function startWorkbench(): void {
  const shell = document.querySelector<HTMLElement>('.app-shell')!;
  shell.inert = true;
  const show = (status: SaveState, detail?: string) => {
    const element = document.getElementById('save-status')!;
    element.textContent = ({ dirty: '存在未保存修改', saving: '正在保存', saved: '已保存', failed: '保存失败' })[status] + (detail ? `：${detail}` : '');
    element.dataset.state = status;
    element.title = '数据仅保存在本浏览器当前来源；浏览器清理可能删除数据，请定期导出JSON备份。';
  };
  async function boot(writable: boolean): Promise<void> {
    let autosave: DraftAutosave | null = null;
    let store: DraftStore | null = null, paused = false;
    let revision = 0;
    let reactionId: string = crypto.randomUUID();
    const databaseName = workbenchDatabaseName();
    const capture = (atRevision: number): ReactionDraft => ({
      schemaVersion: state.rows.some(row => row.compoundReference) ? 2 : 1, reactionId, reactionName: state.reactionName, reagents: structuredClone(state.rows),
      baselineReagentId: state.baseReagentId, updatedAt: new Date().toISOString(), revision: atRevision,
    });
    const fullStorage = () => createFullBackupStorage(window.indexedDB, databaseName, window.localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
    function auxiliaryWrites(enabled: boolean): void {
      setLayoutWritable(enabled);
      setPreferencesWritable(enabled);
    }
    try {
      if (!writable) throw new Error('其他页面正在编辑或浏览器不支持编辑锁；本页修改不会保存，请关闭本页后重开');
      store = indexedDbStore(window.indexedDB, databaseName);
      await store.recover?.(window.localStorage, LAYOUT_STORAGE_KEY, PREFERENCES_KEY);
      reloadLayoutFromStorage();
      // 待同步标记可能刚重放了布局偏好，需要重读已持久化的值。
      reloadPreferencesFromStorage();
      const restored = await loadReactionDraft(store, window.localStorage);
      if (restored) restoreReaction(restored.reactionName, restored.reagents, restored.baselineReagentId);
      revision = restored?.revision ?? 0;
      reactionId = restored?.reactionId ?? reactionId;
      autosave = new DraftAutosave(store, window.localStorage, show);
      auxiliaryWrites(true);
      show('dirty', restored ? '已恢复，正在确认存储' : '首次使用，编辑后自动保存');
      const saver = autosave;
      // 恢复日志可能比IndexedDB新，先补写，不把只读成功当成事务成功。
      if (restored) { saver.changed(restored); void saver.flush(); }
      subscribe(change => {
        if (paused || change.kind !== 'value' && change.kind !== 'structure') return;
        try {
          saver.changed(capture(++revision));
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
    function applyRecovered(draft: ReactionDraft, warning: string | null): void {
      revision = draft.revision;
      reactionId = draft.reactionId;
      restoreReaction(draft.reactionName, draft.reagents, draft.baselineReagentId);
      (document.getElementById('reaction-name') as HTMLInputElement).value = state.reactionName;
      if (warning) show('failed', '恢复已提交，辅助日志待同步，自动保存暂停；请重新打开页面');
      else { paused = false; auxiliaryWrites(true); show('saved'); }
    }

    function inventoryWriteBlock(): string | null {
      if (!inventoryWritesAllowed()) return '正式库存提交尚未获发布授权。请通过固定离线地址和正式构建打开工作台。';
      if (!autosave || !store || paused) return '当前页面无法安全写入库存。请在可保存的编辑页操作。';
      return null;
    }
    function assertInventoryWritable(): void {
      const block = inventoryWriteBlock();
      if (block) throw new Error(block);
    }
    initWorkbench(inventoryWriteBlock);
    monitorInventoryRevision(databaseName, openImportAccess().getInventoryRevision);
    mountInventoryManagement(databaseName, assertInventoryWritable, inventoryWriteBlock);
    mountBackup({
      fullRestoreBlock: () => {
        if (!inventoryWritesAllowed()) return '完整恢复写入仅在隔离验收环境开放或正式离线构建的固定地址可用。当前页面可查看预览。';
        return inventoryWriteBlock();
      },
      exportReaction: async () => {
        await autosave?.flush();
        return createBackup(capture(Math.max(1, revision)), state.layout);
      },
      exportFull: async () => {
        await editor().autosave.flushStrict();
        const { draft, inventory } = await fullStorage().snapshot();
        return encodeFullBackup({
          reaction: draft ?? capture(1), layout: state.layout, preferences: preferences(), inventory,
        });
      },
      previewFull: () => fullStorage().preview(),
      restoreReaction: async backup => {
        const active = editor();
        paused = true;
        auxiliaryWrites(false);
        let committed = false;
        try {
          if (revision === Number.MAX_SAFE_INTEGER) throw new Error('草稿修订号已达到上限');
          const result = await commitBackup(backup, revision + 1, active.store, active.autosave, window.localStorage, LAYOUT_STORAGE_KEY);
          committed = true;
          if (backup.data.layout) restoreLayout(backup.data.layout);
          applyRecovered(result.draft, result.synchronizationError);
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
          applyRecovered(result.draft, warning);
          announceInventoryChange(databaseName, result.inventoryRevision);
          return { inventoryRevision: result.inventoryRevision, warning };
        } finally {
          if (!committed) { paused = false; auxiliaryWrites(true); }
        }
      },
    });
    shell.inert = false;
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') void autosave?.flush(); });
    window.addEventListener('pagehide', () => { void autosave?.flush(); });
    window.addEventListener('beforeunload', event => { if (autosave && !autosave.closeSafe) { event.preventDefault(); event.returnValue = ''; } });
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
