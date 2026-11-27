/* 独立构建与验证，不加载正式工作台。测试文件均运行时合成。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { utils, write } = require('xlsx');

let pw;
try { pw = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

const root = path.resolve('test-results/import-001a/browser');
const makeXlsx = (size, second = false) => {
  const book = utils.book_new();
  const rows = [['名称', '瓶号', 'CAS', '标签', '说明', '质量', '密度', '状态']];
  for (let i = 0; i < size; i++) rows.push([`虚构试剂 ${i}`, `000${i}`, '001-02-3', '12345678901234567890', '1E+08', 123.25, 1.1, '示例']);
  const sheet = utils.aoa_to_sheet(rows);
  sheet.I2 = { t: 'n', f: '1+1', v: 5 };
  sheet['!ref'] = `A1:I${rows.length}`;
  utils.book_append_sheet(book, sheet, '合成冷藏区');
  if (second) utils.book_append_sheet(book, utils.aoa_to_sheet([['区域', '名称'], ['AB-007', 'Synthetic']]), '不同列序');
  return write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
};
const makeCsv = rows => Buffer.from('名称,瓶号,CAS,备注\n' + Array.from({ length: rows }, (_, i) =>
  `虚构试剂 ${i},000${i},001-02-3,"虚构,备注"`).join('\n'));

async function startServer() {
  const server = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const requested = path.resolve(root, '.' + (url.pathname === '/' ? '/index.html' : url.pathname));
    if (!requested.startsWith(root + path.sep) || !fs.existsSync(requested)) {
      response.writeHead(404).end();
      return;
    }
    response.setHeader('Content-Type', requested.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8');
    fs.createReadStream(requested).pipe(response);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}

async function exercise(label, engine, launchOptions, url) {
  const browser = await engine.launch({ headless: true, ...launchOptions });
  const context = await browser.newContext();
  try {
    const page = await context.newPage();
    const errors = [], requests = [];
    page.on('pageerror', e => errors.push(String(e)));
    context.on('request', request => { if (/^(?:https?|wss?):/i.test(request.url())) requests.push(request.url()); });
    await page.goto(url);
    await page.waitForFunction(() => window.importHarness);
    const pageRequests = requests.length;
    await context.setOffline(true);
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    const result = async (name, buffer, options) => {
      await page.locator('#fixture').setInputFiles({ name, mimeType: 'application/octet-stream', buffer });
      return await page.evaluate(async opts => {
        const file = document.getElementById('fixture').files[0];
        const heapBefore = performance.memory?.usedJSHeapSize;
        const start = performance.now();
        const parsed = await window.importHarness.parseWorkbook(file, opts);
        const elapsed = performance.now() - start;
        const heapAfter = performance.memory?.usedJSHeapSize;
        const mainHeapDelta = heapBefore === undefined || heapAfter === undefined ? null : heapAfter - heapBefore;
        if (parsed.status !== 'success') return { parsed, elapsed };
        const sheets = parsed.workbook.sheets.map(s => window.importHarness.inspectSheet(parsed.workbook, s.sheetId));
        return { parsed: { status: parsed.status, sheets, issues: parsed.issues,
          rows: window.importHarness.getRawRows(parsed.workbook, 'sheet-1', 1, 2) }, elapsed, mainHeapDelta };
      }, options);
    };
    const fixture = makeXlsx(150, true);
    const small = await result('合成.xlsx', fixture);
    assert.equal(small.parsed.status, 'success', JSON.stringify(small.parsed.issues));
    assert.deepEqual(small.parsed.sheets.map(s => [s.sheetName, s.rowCount]), [['合成冷藏区', 151], ['不同列序', 2]]);
    assert.equal(small.parsed.rows[1].cells[3].raw, '12345678901234567890');
    assert.equal(small.parsed.rows[1].cells[8].formula.cachedValue, 5);
    for (const [encoding, input, expected] of [
      ['utf-8', Buffer.from('\ufeff虚构,0007'), '虚构'],
      ['gbk', Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 44, 48, 48, 48, 55]), '中文'],
      ['gb18030', Buffer.from([0x95, 0x32, 0x82, 0x36, 44, 48, 48, 48, 55]), '𠀀'],
    ]) {
      const parsed = await result('合成.csv', input, { csvEncoding: encoding });
      assert.equal(parsed.parsed.status, 'success', JSON.stringify(parsed.parsed.issues));
      assert.deepEqual(parsed.parsed.rows[0].cells.map(c => c.raw), [expected, '0007']);
    }
    const malformed = await result('破损.xlsx', fixture.subarray(0, -10));
    assert.equal(malformed.parsed.issues[0].code, 'invalid-zip');
    const disguised = await result('伪装.xlsx', Buffer.from('a,b'));
    assert.equal(disguised.parsed.issues[0].code, 'format-mismatch');
    const cancelled = await page.evaluate(async () => {
      const controller = new AbortController();
      const pending = window.importHarness.parseWorkbook(new File(['名称,编号\n虚构,0007'], '取消.csv'), {}, controller.signal);
      controller.abort();
      return await pending;
    });
    assert.equal(cancelled.status, 'cancelled');
    const timing = [];
    for (const [format, fixtureFor] of [['xlsx', makeXlsx], ['csv', makeCsv]]) {
      for (const size of [150, 2500, 12000]) {
        const buffer = fixtureFor(size);
        const times = [], heapDeltas = [];
        for (let repeat = 0; repeat < 3; repeat++) {
          const scan = await result(`性能合成.${format}`, buffer);
          assert.equal(scan.parsed.status, 'success', JSON.stringify(scan.parsed.issues));
          assert.equal(scan.parsed.sheets[0].rowCount, size + 1);
          times.push(scan.elapsed);
          if (scan.mainHeapDelta !== null) heapDeltas.push(scan.mainHeapDelta);
        }
        times.sort((a, b) => a - b);
        timing.push({ format, rows: size, bytes: buffer.length, medianMs: +times[1].toFixed(1),
          rangeMs: [+(times[0].toFixed(1)), +(times[2].toFixed(1))],
          maxObservedMainHeapDeltaBytes: heapDeltas.length ? Math.max(...heapDeltas) : null });
      }
    }
    const previewTiming = [];
    for (const size of [150, 2500, 12000]) {
      await page.locator('#fixture').setInputFiles({
        name: '合成预览.xlsx', mimeType: 'application/octet-stream', buffer: makeXlsx(size, true),
      });
      const measured = await page.evaluate(async expectedRows => {
        const harness = window.importHarness;
        const file = document.getElementById('fixture').files[0];
        const parsed = await harness.parseWorkbook(file);
        if (parsed.status !== 'success') throw Error(JSON.stringify(parsed.issues));
        const { workbook } = parsed;
        const selections = workbook.sheets.map(sheet => ({
          sessionId: workbook.sessionId, sheetId: sheet.sheetId, headerRow: 1, firstDataRow: 2, lastDataRow: null,
          laboratoryId: null, confirmedLocation: null,
        }));
        const mappings = workbook.sheets.map(sheet => ({
          sheetId: sheet.sheetId, columns: harness.recommendFieldMapping(sheet, [1]).columns,
          purityKind: 'unknown', purityScale: null, densityUnit: 'g/mL',
        }));
        const times = [];
        let preview;
        for (let repeat = 0; repeat < 3; repeat++) {
          const start = performance.now();
          preview = await harness.previewImport(workbook, selections, mappings);
          times.push(performance.now() - start);
          if (!preview.previewId || preview.stats.previewRows !== expectedRows) throw Error(JSON.stringify(preview.issues));
        }
        times.sort((a, b) => a - b);
        const first = preview.rows[0], last = preview.rows.at(-1);
        const confirmed = await harness.previewImport(workbook, selections, mappings, null, {
          expectedPreviewId: preview.previewId,
          decisions: [{ rowKey: first.rowKey, action: 'create-item', compound: { action: 'leave-unlinked' },
            acknowledgedIssueCodes: first.issues.map(issue => issue.code) }],
        });
        return {
          rows: preview.stats.previewRows, medianMs: +times[1].toFixed(1),
          rangeMs: [+(times[0].toFixed(1)), +(times[2].toFixed(1))],
          first: { name: first.itemCandidate.originalImportName, bottle: first.itemCandidate.bottleNumber, rowNumber: first.source.rowNumber },
          last: { sheet: last.source.sheetName, location: last.itemCandidate.location.storage },
          confirmedRows: confirmed.stats.confirmedRows, inventoryCoverage: preview.inventoryCoverage,
        };
      }, size + 1);
      assert.deepEqual(measured.first, { name: '虚构试剂 0', bottle: '0000', rowNumber: 2 });
      assert.deepEqual(measured.last, { sheet: '不同列序', location: 'AB-007' });
      assert.equal(measured.confirmedRows, 1);
      assert.equal(measured.inventoryCoverage, 'batch-only');
      previewTiming.push(measured);
    }
    assert.equal(requests.length, pageRequests, 'offline parsing must not issue network requests');
    const storage = await page.evaluate(async () => ({
      localStorageKeys: localStorage.length,
      databases: typeof indexedDB.databases === 'function' ? (await indexedDB.databases()).length : null,
    }));
    assert.equal(storage.localStorageKeys, 0);
    if (storage.databases !== null) assert.equal(storage.databases, 0);
    assert.deepEqual(errors, []);
    return { browser: label, version: browser.version(), timing, previewTiming, requestsDuringOffline: requests.length - pageRequests, storage, errors };
  } finally { await context.close(); await browser.close(); }
}

(async () => {
  const { build } = await import('vite');
  await build({ root: path.resolve('tests/import/browser'), build: { outDir: root, emptyOutDir: true } });
  const assets = fs.readdirSync(path.join(root, 'assets')).map(name => {
    const content = fs.readFileSync(path.join(root, 'assets', name));
    return { name, bytes: content.length, gzipBytes: gzipSync(content).length };
  });
  const server = await startServer();
  try {
    const url = `http://127.0.0.1:${server.address().port}/`;
    const channel = process.argv[2] || 'chrome';
    const engine = channel === 'firefox' || channel === 'webkit' ? pw[channel] : pw.chromium;
    const result = await exercise(channel, engine, engine === pw.chromium ? { channel, args: ['--enable-precise-memory-info'] } : {}, url);
    const report = { ...result, assets };
    console.log(JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(root, '..', `report-${channel}.json`), JSON.stringify(report, null, 2));
  } finally { await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; });
