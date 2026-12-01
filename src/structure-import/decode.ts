import { maxFileBytes } from './limits';

export function decodeCdxml(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  if (bytes.byteLength > maxFileBytes) throw new Error('CDXML 文件超过 2 MiB');
  const bom = bytes[0] === 0xFF && bytes[1] === 0xFE ? 'utf-16le'
    : bytes[0] === 0xFE && bytes[1] === 0xFF ? 'utf-16be' : 'utf-8';
  try { return new TextDecoder(bom, { fatal: true }).decode(bytes); }
  catch { throw new Error('只能读取 UTF-8 或带 BOM 的 UTF-16 CDXML 文件'); }
}
