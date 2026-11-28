import { beforeEach, expect, test, vi } from 'vitest';
import { indexedDbStore, type ReactionDraft } from '../../src/storage/reaction-draft';

const doubles = vi.hoisted(() => ({ transaction: vi.fn(), close: vi.fn() }));
vi.mock('../../src/storage/database', async original => ({
  ...await original(),
  DATABASE_NAME: 'synthetic-draft-connection',
  openDatabase: async () => doubles,
}));

const draft: ReactionDraft = {
  schemaVersion: 1, reactionId: 'synthetic-draft', reactionName: '合成异常连接', revision: 1,
  updatedAt: '2026-11-21T00:00:00.000Z', baselineReagentId: 'r1',
  reagents: [{ id: 'r1', name: '合成试剂', cas: '', bottle: '', note: '', inventoryItemId: null,
    mw: 100, eq: 1, purity: null, purityKind: 'unknown', rawInputs: {}, density: null,
    densitySelection: { kind: 'manual' }, temp: null, mode: 'mass', actualMassMg: 100, actualVolumeUL: null }],
};

beforeEach(() => { vi.clearAllMocks(); });

test.each(['read', 'write', 'replace', 'recover'] as const)('%s 创建事务失败时释放连接并保留原异常', async operation => {
  const cause = new DOMException('合成事务构造异常', 'InvalidStateError');
  doubles.transaction.mockImplementation(() => { throw cause; });
  const store = indexedDbStore({} as IDBFactory, 'synthetic-draft-connection');
  const pending = operation === 'read' ? store.read()
    : operation === 'write' ? store.write(draft)
    : operation === 'replace' ? store.replace!(draft, null, null)
    : store.recover!({ getItem: () => null, setItem: vi.fn() }, 'synthetic-layout');
  await expect(pending).rejects.toBe(cause);
  expect(doubles.transaction).toHaveBeenCalledOnce();
  expect(doubles.close).toHaveBeenCalledOnce();
});
