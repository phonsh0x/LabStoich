import type { ImportCommitRequest } from '../../import/commit-types';
import { createImportCommitService } from '../../import/commit-import';
import { DATABASE_NAME } from '../../storage/database';
import { createInventoryRepository } from '../../storage/inventory-repository';
import { announceInventoryChange, onInventoryChange } from '../inventory-events';

export const ISOLATED_IMPORT_DATABASE = 'labstoich-import-ui-test-v2';
const RECEIPT_KEY = 'labstoich.import-ui.last-receipt.v1';
const PLAN_PREFIX = 'labstoich.import-ui.request.v1:';

function readReceiptKey(key: string): ReceiptKey | null {
  try {
    const saved: Partial<ReceiptKey> | null = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (typeof saved?.requestId !== 'string' || !/^[0-9a-z-]{1,80}$/i.test(saved.requestId)
      || typeof saved.planFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(saved.planFingerprint)) return null;
    return { requestId: saved.requestId, planFingerprint: saved.planFingerprint };
  } catch { return null; }
}

export interface ReceiptKey {
  readonly requestId: string;
  readonly planFingerprint: string;
}

// 普通 dev、URL 参数及存储内容均不能切换到隔离库。
export function isolatedInventoryWritesAllowed(): boolean {
  return import.meta.env.DEV && import.meta.env.MODE === 'import-ui-test'
    && location.protocol === 'http:' && location.hostname === '127.0.0.1';
}

export function workbenchDatabaseName(): string {
  return isolatedInventoryWritesAllowed() ? ISOLATED_IMPORT_DATABASE : DATABASE_NAME;
}

export function inventoryWritesAllowed(): boolean {
  return isolatedInventoryWritesAllowed() || (import.meta.env.PROD && import.meta.env.MODE === 'production'
    && location.origin === 'http://127.0.0.1:4173');
}

export function openImportAccess(editorBlock?: () => string | null) {
  const isolated = isolatedInventoryWritesAllowed();
  function writeBlock(): string | null {
    if (!inventoryWritesAllowed()) return '当前地址仅可预览，请改用本机固定地址 http://127.0.0.1:4173 打开以保存库存（当前仍可预览与核对文件）。';
    if (editorBlock) return editorBlock();
    return isolated ? null : '库存写入需要持有工作台编辑锁。';
  }
  const databaseName = workbenchDatabaseName();
  const repository = createInventoryRepository(indexedDB, databaseName);
  const service = createImportCommitService(repository);
  return {
    isolated,
    writeBlock,
    get canWrite() { return writeBlock() === null; },
    watchChanges: (listener: (revision: number) => void) => onInventoryChange(databaseName, listener),
    getSnapshot: repository.getSnapshot,
    getInventoryRevision: repository.getInventoryRevision,
    getImportBatch: repository.getImportBatch,
    getOriginsByEntity: repository.getOriginsByEntity,
    prepare: service.prepareImportCommit,
    getReceipt: service.getImportCommitResult,
    async commit(request: ImportCommitRequest) {
      const block = writeBlock();
      if (block) throw new Error(block);
      // 只记录查询键。页面关闭或刷新后用同一请求核对事务结果。
      const key: ReceiptKey = { requestId: request.requestId, planFingerprint: request.planFingerprint };
      try {
        const stored = JSON.stringify(key);
        localStorage.setItem(PLAN_PREFIX + key.planFingerprint, stored);
        localStorage.setItem(RECEIPT_KEY, stored);
      }
      catch { throw new Error('浏览器无法保存回执查询键，本次尚未写入库存。请检查本地存储权限后重试。'); }
      const result = await service.commitImport(request);
      if (result.status === 'committed') announceInventoryChange(databaseName, result.inventoryRevisionAfter);
      return result;
    },
    latestReceiptKey: () => writeBlock() === null ? readReceiptKey(RECEIPT_KEY) : null,
    receiptKeyForPlan(planFingerprint: string): ReceiptKey | null {
      if (writeBlock() || !/^[0-9a-f]{64}$/.test(planFingerprint)) return null;
      const saved = readReceiptKey(PLAN_PREFIX + planFingerprint);
      return saved?.planFingerprint === planFingerprint ? saved : null;
    },
  };
}
