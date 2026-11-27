import { importLimits as limits, ParseFailure } from './limits';

interface ZipEntry {
  readonly path: string;
  readonly method: number;
  readonly data: Uint8Array<ArrayBuffer>;
  readonly expanded: number;
  readonly checksum: number;
}
const badZip = () => new ParseFailure('invalid-zip', 'XLSX 的 ZIP 目录、文件边界或校验值无效');
const zipLimit = () => new ParseFailure('zip-limit', 'XLSX 的文件项、解压大小或压缩比超限');

// 仅接受单卷 ZIP32 的 stored/deflate。目录与本地头必须描述同一段字节。
function entries(bytes: Uint8Array<ArrayBuffer>): ZipEntry[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  let end = bytes.length - 22;
  while (end >= Math.max(0, bytes.length - 65_557)) {
    if (u32(end) === 0x06054b50 && end + 22 + u16(end + 20) === bytes.length) break;
    end--;
  }
  if (end < Math.max(0, bytes.length - 65_557)) throw badZip();
  const count = u16(end + 10), directory = u32(end + 16);
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count || directory + u32(end + 12) !== end || !count) throw badZip();
  if (count > limits.zipEntries) throw zipLimit();
  const found: ZipEntry[] = [], spans: [number, number][] = [], names = new Set<string>();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let cursor = directory, total = 0;
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || u32(cursor) !== 0x02014b50 || u16(cursor + 34)) throw badZip();
    const flags = u16(cursor + 8), method = u16(cursor + 10), checksum = u32(cursor + 16);
    const packed = u32(cursor + 20), expanded = u32(cursor + 24), local = u32(cursor + 42);
    const nameLength = u16(cursor + 28), extraLength = u16(cursor + 30), commentLength = u16(cursor + 32);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    if (next > end || !nameLength || nameLength > 256 || flags & ~0x80e || (method !== 0 && method !== 8)) throw badZip();
    const rawName = bytes.subarray(cursor + 46, cursor + 46 + nameLength), path = decoder.decode(rawName);
    const parts = path.replace(/\/$/, '').split('/'), key = path.toLowerCase();
    if (parts.some(p => !p || p === '.' || p === '..' || ['__proto__', 'constructor', 'prototype'].includes(p.toLowerCase())) || /[\\:\x00-\x1f]/.test(path) || names.has(key)) throw badZip();
    names.add(key);
    total += expanded;
    if (expanded > limits.zipEntryBytes || total > limits.zipOutputBytes || expanded > Math.max(1024, packed * limits.zipRatio)) throw zipLimit();
    if ((method === 0 && packed !== expanded) || local + 30 > directory || u32(local) !== 0x04034b50 ||
        u16(local + 6) !== flags || u16(local + 8) !== method || u16(local + 26) !== nameLength) throw badZip();
    const start = local + 30 + nameLength + u16(local + 28);
    const dataEnd = start + packed;
    if (dataEnd > directory || rawName.some((v, index) => v !== bytes[local + 30 + index])) throw badZip();
    let stop = dataEnd;
    if (flags & 8) {
      // 位 3 表示尺寸由紧随压缩数据的 descriptor 提供。
      if (stop + 4 <= directory && u32(stop) === 0x08074b50) stop += 4;
      if (stop + 12 > directory || u32(stop) !== checksum || u32(stop + 4) !== packed || u32(stop + 8) !== expanded) throw badZip();
      stop += 12;
    } else if (u32(local + 14) !== checksum || u32(local + 18) !== packed || u32(local + 22) !== expanded) throw badZip();
    spans.push([local, stop]);
    found.push({ path, method, data: bytes.subarray(start, dataEnd), expanded, checksum });
    cursor = next;
  }
  if (cursor !== end) throw badZip();
  let offset = 0;
  for (const [start, stop] of spans.sort((a, b) => a[0] - b[0])) {
    if (start !== offset) throw badZip();
    offset = stop;
  }
  if (offset !== directory) throw badZip();
  return found;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value;
});
function checkCrc(bytes: Uint8Array, expected: number): void {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 0xff]!;
  if (((crc ^ 0xffffffff) >>> 0) !== expected) throw badZip();
}

async function inflate(entry: ZipEntry): Promise<Uint8Array> {
  if (entry.method === 0) return entry.data;
  let transform: DecompressionStream;
  try { transform = new DecompressionStream('deflate-raw'); }
  catch { throw new ParseFailure('browser-unsupported', '浏览器不支持有界 XLSX 解压，请使用支持 deflate-raw 的浏览器'); }
  let next = 0;
  const reader = new ReadableStream<Uint8Array<ArrayBuffer>>({
    pull(controller) {
      if (next >= entry.data.length) controller.close();
      else {
        const chunk = entry.data.subarray(next, next + 1024);
        next += chunk.length;
        controller.enqueue(chunk);
      }
    },
  }).pipeThrough(transform).getReader();
  const output = new Uint8Array(entry.expanded);
  let used = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > output.length - used) throw zipLimit();
      output.set(value, used);
      used += value.length;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof ParseFailure) throw error;
    throw badZip();
  } finally { reader.releaseLock(); }
  if (used !== output.length) throw badZip();
  return output;
}

/** 消费端只接收已验证的数据，绝不把原 ZIP 再交给另一套解压逻辑。 */
export async function readZip(bytes: Uint8Array<ArrayBuffer>, consume: (path: string, data: Uint8Array) => void): Promise<void> {
  for (const entry of entries(bytes)) {
    const data = await inflate(entry);
    checkCrc(data, entry.checksum);
    consume(entry.path, data);
  }
}
