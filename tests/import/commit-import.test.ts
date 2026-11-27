import { describe, expect, it, vi } from 'vitest';
import { utils, write } from 'xlsx';
import { createImportCommitService } from '../../src/import/commit-import';
import { parseFileCore } from '../../src/import/parse-core';
import type { ImportCommitConfirmation, ImportCommitRequest } from '../../src/import/commit-types';
import type { InventorySnapshot } from '../../src/import/preview-types';
import { DatabaseOpenError } from '../../src/storage/database';
import { validImportBatch, validImportOrigin } from '../../src/storage/inventory-records';
import { InventoryStoreError, type ImportBatch, type InventoryWritePlan } from '../../src/storage/inventory-types';
import { compound } from '../storage/inventory-fixtures';
import { confirmationFor, syntheticSheets } from './commit-fixtures';

const empty: InventorySnapshot = { inventoryRevision: 0, compounds: [], items: [] };
function fakeRepository(snapshot: InventorySnapshot = empty) {
  let current = snapshot;
  const batches: ImportBatch[] = [];
  const getSnapshot = vi.fn(async () => current);
  const writeInventory = vi.fn(async (plan: InventoryWritePlan) => {
    if (plan.expectedInventoryRevision !== current.inventoryRevision) throw new InventoryStoreError('stale-revision', 'fixture');
    if (plan.addBatch) batches.push(plan.addBatch);
    current = { inventoryRevision: current.inventoryRevision + 1,
      compounds: [...current.compounds, ...plan.addCompounds ?? []], items: [...current.items, ...plan.addItems ?? []] };
    return current.inventoryRevision;
  });
  return {
    getSnapshot, writeInventory, advance: () => { current = { ...current, inventoryRevision: current.inventoryRevision + 1 }; },
    getBatchByRequestId: async (key: string) => batches.find(batch => batch.requestId === key),
    getBatchByPlanFingerprint: async (key: string) => batches.find(batch => batch.planFingerprint === key),
  };
}

async function csv(text = '名称,瓶号\n合成新身份,0001\n合成未知,0002') {
  const parsed = await parseFileCore(new File([text], '合成.csv'));
  if (parsed.status !== 'success') throw new Error('CSV 合成样本解析失败');
  return parsed.workbook;
}
async function xlsx() {
  const book = utils.book_new();
  for (const sheet of syntheticSheets) utils.book_append_sheet(book, utils.aoa_to_sheet(sheet.rows), sheet.name);
  const parsed = await parseFileCore(new File([new Uint8Array(write(book, { type: 'array', bookType: 'xlsx' }))], '合成.xlsx'));
  if (parsed.status !== 'success') throw new Error('XLSX 合成样本解析失败');
  return parsed.workbook;
}

type Service = ReturnType<typeof createImportCommitService>;
async function prepare(service: Service, input: ImportCommitConfirmation): Promise<ImportCommitRequest> {
  const result = await service.prepareImportCommit(input);
  if (result.status !== 'prepared') throw Error(JSON.stringify(result));
  return result.request;
}

describe('库存提交契约', () => {
  it('单 Sheet 确认阶段只读，提交才生成稳定 ID 和实际统计', async () => {
    const repo = fakeRepository();
    const service = createImportCommitService(repo);
    const request = await prepare(service, await confirmationFor(await csv(), empty, 'same'));
    expect(repo.writeInventory).not.toHaveBeenCalled();
    const result = await service.commitImport(request);
    expect(result).toMatchObject({ status: 'committed', requestId: 'same', inventoryRevisionBefore: 0, inventoryRevisionAfter: 1,
      counts: { compounds: 1, items: 2, origins: 3, skipped: 0 } });
    const plan = repo.writeInventory.mock.calls[0]![0];
    expect(plan.addItems?.[0]?.compoundId).toBe(plan.addCompounds?.[0]?.compoundId);
    expect(plan.addItems?.[1]?.compoundId).toBeNull();
    expect(plan.addItems?.[1]?.bottleNumber).toBe('0002');
    expect(plan.addBatch?.batchId).toBe('import:batch:' + request.planFingerprint);
  });

  it('多 Sheet 保留原行列、HPLC、室温条件及坏 MW 证据，已有 Compound 保持原样', async () => {
    const known = compound('known', '64-17-5');
    const snapshot = { ...empty, compounds: [known], inventoryRevision: 4 };
    const repo = fakeRepository(snapshot), service = createImportCommitService(repo);
    const request = await prepare(service, await confirmationFor(await xlsx(), snapshot, 'multi'));
    const result = await service.commitImport(request);
    expect(result).toMatchObject({ status: 'committed', counts: { compounds: 1, items: 4, origins: 7, skipped: 2 },
      linkedCompoundIds: ['known'], inventoryRevisionAfter: 5 });
    const plan = repo.writeInventory.mock.calls[0]![0];
    expect(validImportBatch(plan.addBatch!)).toBe(true);
    expect(plan.addOrigins?.every(origin => validImportOrigin(origin, plan.addBatch!))).toBe(true);
    expect(plan.updateCompounds).toBeUndefined();
    expect((await repo.getSnapshot()).compounds[0]).toEqual(known);
    expect(plan.addItems?.slice(0, 2).map(item => [item.compoundId, item.bottleNumber, item.location?.rawText]))
      .toEqual([['known', '0001', '合成位置 A'], ['known', '0002', '合成位置 B']]);
    expect(plan.addItems?.[0]?.purity).toMatchObject({ kind: 'hplc-area-percent', value: 98.5 });
    expect(plan.addDensityReferences).toBeUndefined();
    expect(plan.addDensityBindings?.map(binding => [binding.bottleDensity?.referenceTemperatureC, binding.bottleDensity?.verificationStatus]))
      .toEqual([[20, 'unverified'], [25, 'unverified']]);
    expect(plan.addCompounds?.[0]?.averageMolarMass).toBeNull();
    const source = plan.addOrigins?.find(origin => origin.sheetName === '合成次库' && origin.rowNumber === 2 && origin.entityType === 'inventory-item');
    expect(source?.fields.find(field => field.target === 'averageMolarMass')).toMatchObject({
      columnIndex: 3, raw: '不能作为数值', value: null, decision: 'discarded', reason: 'source-invalid',
    });
    expect(plan.addBatch?.commit?.rows.filter(row => row.action === 'skip').map(row => row.rowNumber)).toEqual([5, 6]);
  });

  it('每行须明确处理，坏引用、未确认警告和全跳过无写入', async () => {
    const repo = fakeRepository(), service = createImportCommitService(repo);
    const input = await confirmationFor(await csv(), empty, 'undecided');
    expect(await service.prepareImportCommit({ ...input, decisions: input.decisions.slice(1) })).toMatchObject({ code: 'decision-required' });
    const invalid = { ...input, decisions: [
      { ...input.decisions[0]!, action: 'create-item' as const, compound: { action: 'link-existing' as const, compoundId: 'missing' }, acknowledgedIssueCodes: [] },
      input.decisions[1]!,
    ] };
    expect(await service.prepareImportCommit(invalid)).toMatchObject({ code: 'invalid-reference' });
    expect(await service.prepareImportCommit({ ...input, decisions: input.decisions.map(row => ({ rowKey: row.rowKey, action: 'skip' })) }))
      .toMatchObject({ code: 'nothing-to-import' });
    const warn = await confirmationFor(await csv('名称,MW\n合成新身份,无效'), empty, 'warn');
    expect(await service.prepareImportCommit({ ...warn, decisions: warn.decisions.map(row => ({ ...row, acknowledgedIssueCodes: [] })) }))
      .toMatchObject({ code: 'decision-required' });
    expect(repo.writeInventory).not.toHaveBeenCalled();
  });

  it('源数据、选表位置、映射或决定变化使旧确认失效', async () => {
    const repo = fakeRepository(), service = createImportCommitService(repo);
    const input = await confirmationFor(await csv(), empty, 'source-change');
    const request = await prepare(service, input);
    const changed = structuredClone(request.workbook);
    Object.assign(changed.sheets[0]!.rows[1]!.cells[0]!, { raw: '源值变化' });
    for (const update of [
      { ...request, workbook: changed },
      { ...request, selections: [{ ...request.selections[0]!, laboratoryId: 'different-lab' }] },
      { ...request, mappings: [{ ...request.mappings[0]!, purityKind: 'mass-percent' as const }] },
      { ...request, decisions: [{ rowKey: request.decisions[0]!.rowKey, action: 'skip' as const }, request.decisions[1]!] },
    ]) expect(await service.commitImport(update)).toMatchObject({ status: 'stale-preview', code: 'plan-changed' });
    expect(await service.prepareImportCommit({ ...input, workbook: changed })).toMatchObject({ code: 'stale-preview' });
    expect(repo.writeInventory).not.toHaveBeenCalled();
  });

  it('请求重放返回原回执，稳定计划跨解析会话去重，重复请求内容冲突', async () => {
    const repo = fakeRepository(), service = createImportCommitService(repo);
    const req = await prepare(service, await confirmationFor(await csv(), empty, 'repeat'));
    const first = await service.commitImport(req);
    expect(first.status).toBe('committed');
    repo.advance();
    expect(await service.commitImport(req)).toEqual({ ...first, status: 'already-imported' });
    expect(await service.getImportCommitResult(req.requestId)).toEqual({ ...first, status: 'already-imported' });
    const other = await confirmationFor(await csv(), empty, 'other-request');
    expect(await service.prepareImportCommit(other)).toEqual({ ...first, status: 'already-imported' });
    expect(await service.prepareImportCommit({ ...req, decisions: req.decisions.slice(1) }))
      .toMatchObject({ status: 'failed', code: 'request-conflict' });
    expect(repo.writeInventory).toHaveBeenCalledTimes(1);
  });

  it('同名异内容能独立确认，旧修订在写前及事务失败时均拒绝', async () => {
    const repo = fakeRepository(), service = createImportCommitService(repo);
    const first = await prepare(service, await confirmationFor(await csv(), empty, 'first'));
    repo.advance();
    expect(await service.commitImport(first)).toMatchObject({ status: 'stale-preview', code: 'stale-inventory-revision' });
    expect(repo.writeInventory).not.toHaveBeenCalled();
    const snapshot = await repo.getSnapshot();
    const other = await prepare(service, await confirmationFor(await csv('名称,瓶号\n合成另一个,0003'), snapshot, 'second'));
    expect(other.planFingerprint).not.toBe(first.planFingerprint);
    repo.writeInventory.mockRejectedValueOnce(new InventoryStoreError('stale-revision', 'race'));
    expect(await service.commitImport(other)).toMatchObject({ code: 'stale-inventory-revision' });
    expect(await service.commitImport(other)).toMatchObject({ status: 'committed' });
  });

  it.each([
    [new InventoryStoreError('id-conflict', 'fixture'), 'entity-id-conflict'],
    [new InventoryStoreError('quota-exceeded', 'fixture'), 'quota-exceeded'],
    [new InventoryStoreError('transaction-failed', 'fixture'), 'transaction-failed'],
    [new InventoryStoreError('invalid-record', 'fixture'), 'invalid-reference'],
    [new DatabaseOpenError('incompatible', 'fixture'), 'database-incompatible'],
  ])('将仓储错误转换为可诊断失败，保留请求标识', async (error, code) => {
    const repo = fakeRepository(), service = createImportCommitService(repo);
    const request = await prepare(service, await confirmationFor(await csv(), empty, 'failure-fixture'));
    repo.writeInventory.mockRejectedValueOnce(error);
    expect(await service.commitImport(request)).toMatchObject({ status: 'failed', requestId: 'failure-fixture', code });
    expect(await service.getImportCommitResult('failure-fixture')).toBeNull();
  });

  it('在仓储确认完成前不会返回成功', async () => {
    const repo = fakeRepository(), service = createImportCommitService(repo);
    const request = await prepare(service, await confirmationFor(await csv(), empty, 'pending'));
    let resolveWrite!: (revision: number) => void;
    let markWriting!: () => void;
    const entered = new Promise<void>(resolve => { markWriting = resolve; });
    repo.writeInventory.mockImplementationOnce(() => {
      markWriting();
      return new Promise(resolve => { resolveWrite = resolve; });
    });
    let returned = false;
    const pending = service.commitImport(request).then(result => { returned = true; return result; });
    await entered;
    expect(returned).toBe(false);
    resolveWrite(1);
    expect(await pending).toMatchObject({ status: 'committed' });
  });
});
