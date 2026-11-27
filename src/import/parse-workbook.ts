import ParseWorker from './parse.worker?worker&inline';
import { importLimits } from './limits';
import type { ParsedRow, ParsedSheet, ParsedWorkbook, ParseOptions, WorkbookParseResult } from './types';

export { importLimits } from './limits';
export type * from './types';

/** 浏览器公开入口。Worker 内联于本地模块，启动不需要额外网络请求。 */
export function parseWorkbook(file: File, options: ParseOptions = {}, signal?: AbortSignal): Promise<WorkbookParseResult> {
  const fileName = file.name.split(/[\\/]/).at(-1) ?? '';
  return new Promise(resolve => {
    let worker: Worker | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let finished = false;
    const finish = (result: WorkbookParseResult) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker?.terminate();
      signal?.removeEventListener('abort', cancel);
      resolve(result);
    };
    const fail = (code: string, message: string, status: 'rejected' | 'cancelled' = 'rejected') => finish({
      status, issues: [{ code, message, severity: 'error', source: { fileName, sheetId: null, sheetName: null, rowNumber: null }, columnIndex: null, fieldPath: null }],
    });
    const cancel = () => fail('cancelled', '已取消解析', 'cancelled');
    if (signal?.aborted) { cancel(); return; }
    if (file.size > importLimits.fileBytes) { fail('file-limit', '文件超过 20 MiB'); return; }
    try {
      worker = new ParseWorker();
      worker.onmessage = (event: MessageEvent<WorkbookParseResult>) => finish(event.data);
      worker.onerror = event => { event.preventDefault(); fail('worker-error', '解析 Worker 无法完成处理'); };
      worker.onmessageerror = () => fail('worker-error', '解析 Worker 返回的数据无法读取');
      signal?.addEventListener('abort', cancel, { once: true });
      timer = setTimeout(() => fail('timeout', '解析超过 15 秒，已停止'), importLimits.timeoutMs);
      worker.postMessage({ file, options });
    } catch { fail('worker-error', '无法启动解析 Worker'); }
  });
}

export function inspectSheet(workbook: ParsedWorkbook, sheetId: string): Omit<ParsedSheet, 'rows'> | null {
  const sheet = workbook.sheets.find(candidate => candidate.sheetId === sheetId);
  if (!sheet) return null;
  const { rows: _rows, ...summary } = sheet;
  return summary;
}

/** 按源行号（含闭区间两端）取数据，空行不补造。 */
export function getRawRows(workbook: ParsedWorkbook, sheetId: string, first = 1, last = Number.MAX_SAFE_INTEGER): readonly ParsedRow[] {
  return workbook.sheets.find(sheet => sheet.sheetId === sheetId)?.rows.filter(row => row.rowNumber >= first && row.rowNumber <= last) ?? [];
}
