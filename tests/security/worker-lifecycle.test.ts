import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { WorkbookParseResult } from '../../src/import/types';

const probe = vi.hoisted(() => ({
  created: 0, terminated: 0, throwOnPost: false,
  instance: null as null | {
    onmessage: ((event: { data: WorkbookParseResult }) => void) | null;
    onerror: ((event: { preventDefault(): void }) => void) | null;
    onmessageerror: (() => void) | null;
  },
}));
vi.mock('../../src/import/parse.worker?worker&inline', () => ({ default: class {
  onmessage = null;
  onerror = null;
  onmessageerror = null;
  constructor() { probe.created++; probe.instance = this; }
  postMessage() { if (probe.throwOnPost) throw new Error('synthetic postMessage failure'); }
  terminate() { probe.terminated++; }
} }));
import { parseWorkbook } from '../../src/import/parse-workbook';
import { importLimits } from '../../src/import/limits';

beforeEach(() => { vi.useFakeTimers(); probe.created = probe.terminated = 0; probe.throwOnPost = false; probe.instance = null; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const file = () => new File(['名称\n合成'], 'synthetic.csv');

test.each(['message', 'error', 'messageerror', 'post-throw'] as const)('Worker %s 后终止并解除定时器和监听', async kind => {
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  probe.throwOnPost = kind === 'post-throw';
  const pending = parseWorkbook(file(), {}, controller.signal);
  const worker = probe.instance!;
  const response = { status: 'rejected', issues: [] } as const;
  if (kind === 'message') worker.onmessage!({ data: response });
  if (kind === 'error') worker.onerror!({ preventDefault: vi.fn() });
  if (kind === 'messageerror') worker.onmessageerror!();
  const result = await pending;
  expect(result.status).toBe('rejected');
  if (kind !== 'message') expect(result.issues[0]?.code).toBe('worker-error');
  expect(probe.terminated).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  controller.abort();
  worker.onmessage!({ data: response });
  expect(probe.terminated).toBe(1);
});

test('静默Worker到15秒才超时，随后取消或晚消息不再完成第二次', async () => {
  const controller = new AbortController();
  const pending = parseWorkbook(file(), {}, controller.signal);
  vi.advanceTimersByTime(importLimits.timeoutMs - 1);
  expect(probe.terminated).toBe(0);
  vi.advanceTimersByTime(1);
  expect((await pending).issues[0]?.code).toBe('timeout');
  controller.abort();
  probe.instance!.onmessage!({ data: { status: 'rejected', issues: [] } });
  expect(probe.terminated).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('处理中取消释放Worker且保留cancelled结果', async () => {
  const controller = new AbortController();
  const pending = parseWorkbook(file(), {}, controller.signal);
  controller.abort();
  expect((await pending).status).toBe('cancelled');
  expect(probe.terminated).toBe(1);
  expect(vi.getTimerCount()).toBe(0);
});

test('预取消和超大文件在创建Worker之前拒绝', async () => {
  const controller = new AbortController(); controller.abort();
  expect((await parseWorkbook(file(), {}, controller.signal)).status).toBe('cancelled');
  const oversized = new File([], 'synthetic.csv');
  Object.defineProperty(oversized, 'size', { value: importLimits.fileBytes + 1 });
  expect((await parseWorkbook(oversized)).issues[0]?.code).toBe('file-limit');
  expect(probe.created).toBe(0);
  expect(vi.getTimerCount()).toBe(0);
});
