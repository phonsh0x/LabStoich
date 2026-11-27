export const importLimits = Object.freeze({
  fileBytes: 20 * 1024 * 1024,
  zipOutputBytes: 64 * 1024 * 1024,
  zipEntryBytes: 16 * 1024 * 1024,
  zipEntries: 512,
  zipRatio: 250,
  xmlDepth: 64,
  xmlElements: 2_000_000,
  sheets: 32,
  rows: 50_000,
  columns: 256,
  cells: 500_000,
  cellText: 32_767,
  outputText: 16 * 1024 * 1024,
  timeoutMs: 15_000,
  warnings: 200,
});

// 同一共享字符串可被引用数十万次，ZIP 解压额度无法约束复制到主线程后的体积。
export function outputTextBudget(): (fields: readonly unknown[]) => void {
  let characters = 0;
  return fields => {
    for (const field of fields) if (typeof field === 'string') characters += field.length;
    if (characters > importLimits.outputText) throw new ParseFailure('output-text-limit', '解析结果的累计文本超限');
  };
}

export class ParseFailure extends Error {
  constructor(readonly code: string, message: string, readonly rowNumber: number | null = null, readonly columnIndex: number | null = null) { super(message); }
}
