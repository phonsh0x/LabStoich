import { expect, test } from 'vitest';
import { readZip } from '../../src/import/zip';
import { inspectXml, type SourceIndex } from '../../src/import/xlsx-xml';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import { fullBackupFixture } from '../storage/full-backup-fixtures';

// 独立的零内容ZIP32夹具，不依赖正式ZIP解析器构造攻击样本。
function zip(names: string[], packed = 0, expanded = packed, method = 0): Uint8Array<ArrayBuffer> {
  const encoded = names.map(name => new TextEncoder().encode(name));
  const localSize = encoded.reduce((sum, name) => sum + 30 + name.length + packed, 0);
  const directorySize = encoded.reduce((sum, name) => sum + 46 + name.length, 0);
  const bytes = new Uint8Array(localSize + directorySize + 22), view = new DataView(bytes.buffer);
  const word = (at: number, value: number) => view.setUint16(at, value, true);
  const long = (at: number, value: number) => view.setUint32(at, value, true);
  let local = 0, central = localSize;
  for (const name of encoded) {
    long(local, 0x04034b50); word(local + 8, method); long(local + 18, packed); long(local + 22, expanded); word(local + 26, name.length);
    bytes.set(name, local + 30);
    long(central, 0x02014b50); word(central + 10, method); long(central + 20, packed); long(central + 24, expanded);
    word(central + 28, name.length); long(central + 42, local); bytes.set(name, central + 46);
    local += 30 + name.length + packed; central += 46 + name.length;
  }
  long(central, 0x06054b50); word(central + 8, names.length); word(central + 10, names.length);
  long(central + 12, directorySize); long(central + 16, localSize);
  return bytes;
}

test('对照零内容ZIP可被读取，攻击样本不是因为统一坏夹具而通过', async () => {
  const paths: string[] = [];
  await readZip(zip(['one.xml', 'two.xml']), path => paths.push(path));
  expect(paths).toEqual(['one.xml', 'two.xml']);
});
test.each(['../a.xml', '/a.xml', 'a/../b.xml', 'a\\b.xml', 'a:evil.xml', '__proto__/a.xml', 'a//b.xml'])('ZIP危险路径%s在消费前拒绝', async path => {
  let consumed = false;
  await expect(readZip(zip([path]), () => { consumed = true; })).rejects.toMatchObject({ code: 'invalid-zip' });
  expect(consumed).toBe(false);
});
test('ZIP大小写冲突、头名不一致和数据跨度重叠均在解压前拒绝', async () => {
  const cases = [zip(['one.xml', 'ONE.xml']), zip(['one.xml']), zip(['one.xml', 'two.xml'])];
  cases[1]![30] = 120;
  const overlap = cases[2]!, view = new DataView(overlap.buffer);
  const directory = view.getUint32(overlap.length - 6, true);
  view.setUint32(directory + 46 + 'one.xml'.length + 42, 0, true);
  for (const bytes of cases) await expect(readZip(bytes, () => {})).rejects.toMatchObject({ code: 'invalid-zip' });
});
test('ZIP加密与不支持压缩方式被拒绝', async () => {
  const bytes = zip(['one.xml']), view = new DataView(bytes.buffer);
  const directory = view.getUint32(bytes.length - 6, true);
  view.setUint16(directory + 8, 1, true); view.setUint16(6, 1, true);
  await expect(readZip(bytes, () => {})).rejects.toMatchObject({ code: 'invalid-zip' });
  await expect(readZip(zip(['one.xml'], 0, 0, 99), () => {})).rejects.toMatchObject({ code: 'invalid-zip' });
});
test('声明单项/总量/压缩比炸弹在分配和消费前拒绝，实际夹具不超过400KiB', async () => {
  const cases = [zip(['one.xml'], 0, 1025, 8), zip(['one.xml'], 0, 16 * 1024 * 1024 + 1, 8),
    zip(['a.xml', 'b.xml', 'c.xml', 'd.xml', 'e.xml'], 70_000, 16 * 1024 * 1024, 8)];
  for (const bytes of cases) {
    expect(bytes.length).toBeLessThan(400 * 1024);
    let consumed = false;
    await expect(readZip(bytes, () => { consumed = true; })).rejects.toMatchObject({ code: 'zip-limit' });
    expect(consumed).toBe(false);
  }
});

const sourceIndex = (): SourceIndex => ({ sheets: [], relationships: new Map(), cells: new Map(), elements: 0, cellCount: 0, xlsxContentType: false });
test.each([
  '<!DOCTYPE worksheet SYSTEM "https://invalid.example/xxe"><worksheet/>',
  '<!DOCTYPE worksheet [<!ENTITY a "synthetic"><!ENTITY b "&a;&a;">]><worksheet>&b;</worksheet>',
])('XML外部与嵌套实体声明一律拒绝，不进行实体展开', xml => {
  expect(() => inspectXml('xl/worksheets/a.xml', new TextEncoder().encode(xml), sourceIndex())).toThrow('不允许 DTD');
});
test('XML异常UTF-8、未绑定前缀和二维稀疏范围不能绕过边界', () => {
  expect(() => inspectXml('test.xml', Uint8Array.of(0xc0, 0xaf), sourceIndex())).toThrow();
  for (const xml of ['<x:worksheet/>', '<worksheet><dimension ref="A1:IV50001"/></worksheet>', '<worksheet><row><c r="IW1"/></row></worksheet>']) {
    expect(() => inspectXml('xl/worksheets/a.xml', new TextEncoder().encode(xml), sourceIndex())).toThrow();
  }
});

async function signed(payload: unknown): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload))));
  return JSON.stringify({ ...payload as object, integrity: { algorithm: 'SHA-256', digest: Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('') } });
}
test('摘要不是认证：重新计算摘要后的合法内容变化可解析，原摘要不能保护修改', async () => {
  const { json } = await encodeFullBackup(fullBackupFixture());
  const { integrity: _integrity, ...payload } = JSON.parse(json);
  payload.data.reaction.reactionName = '合成已重新计算摘要';
  await expect(parseWorkbenchBackup(JSON.stringify({ ...payload, integrity: _integrity }))).rejects.toThrow('SHA-256');
  expect((await parseWorkbenchBackup(await signed(payload))).data.reaction.reactionName).toBe('合成已重新计算摘要');
});
test.each(['dangerous-row-id', 'duplicate-density-id', 'dangling-binding', 'unsafe-revision', 'nonfinite'] as const)('即使重新计算摘要也拒绝%s', async kind => {
  const { json } = await encodeFullBackup(fullBackupFixture());
  const { integrity: _integrity, ...payload } = JSON.parse(json);
  if (kind === 'dangerous-row-id') payload.data.reaction.reagents[1].id = '\"><img src=x onerror=alert(1)>';
  if (kind === 'duplicate-density-id') payload.data.inventory.densityReferences.push(payload.data.inventory.densityReferences[0]);
  if (kind === 'dangling-binding') payload.data.inventory.densityBindings[0].referenceIds = ['synthetic-missing'];
  if (kind === 'unsafe-revision') payload.data.inventory.inventoryRevision = Number.MAX_SAFE_INTEGER + 1;
  let input = await signed(payload);
  if (kind === 'nonfinite') input = input.replace('"revision":2', '"revision":1e999');
  await expect(parseWorkbenchBackup(input)).rejects.toThrow();
});
