/* 五行、侧栏展开、100% 页面缩放；逐帧动态检查与原生最大化窗口。 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
let pw;
try { pw = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }
const out = 'test-results/search-fix-001';
async function observe(page, url, label) {
  await page.goto(url);
  await page.waitForFunction(() => !document.querySelector('.app-shell').inert);
  await page.evaluate(() => document.fonts.ready);
  assert.equal(await page.locator('tbody tr[data-row]').count(), 5);
  assert.equal(await page.locator('#btn-toggle-search').getAttribute('aria-expanded'), 'true');
  const samples = await page.evaluate(async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    for (let i = 0; i < 12; i++) await frame();
    const wrap = document.querySelector('#table-wrap'), table = wrap.querySelector('table');
    const states = new Set();
    let mutations = 0;
    const observer = new MutationObserver(records => { mutations += records.length; });
    observer.observe(table, { attributes: true, subtree: true, attributeFilter: ['style'] });
    try {
      for (let i = 0; i < 60; i++) {
        await frame();
        states.add(JSON.stringify({ port: [wrap.clientWidth, wrap.clientHeight], extent: [wrap.scrollWidth, wrap.scrollHeight],
          table: table.getBoundingClientRect().width, columns: [...table.querySelectorAll('col')].map(col => col.style.width) }));
      }
    } finally { observer.disconnect(); }
    return { viewport: [innerWidth, innerHeight], zoom: visualViewport.scale, dpr: devicePixelRatio,
      frames: 60, states: [...states].map(value => JSON.parse(value)), mutations };
  });
  assert.equal(samples.zoom, 1);
  assert.equal(samples.states.length, 1, JSON.stringify(samples));
  assert.equal(samples.mutations, 0, JSON.stringify(samples));
  await page.screenshot({ path: `${out}/${label}.png`, fullPage: true });
  return samples;
}
(async () => {
  await fs.mkdir(out, { recursive: true });
  const vite = await import('vite');
  const server = await vite.createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  try {
    const url = 'http://127.0.0.1:' + server.httpServer.address().port;
    const report = {};
    for (const channel of ['chrome', 'msedge']) {
      const browser = await pw.chromium.launch({ channel, headless: false,
        args: ['--start-maximized', '--force-device-scale-factor=1.25'] });
      try {
        const native = await browser.newContext({ viewport: null });
        const page = await native.newPage();
        const session = await native.newCDPSession(page);
        const { windowId } = await session.send('Browser.getWindowForTarget');
        await session.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'maximized' } });
        const maximized = await observe(page, url, `${channel}-five-rows-maximized`);
        const { bounds } = await session.send('Browser.getWindowBounds', { windowId });
        assert.equal(bounds.windowState, 'maximized');
        const matrix = [];
        for (const [width, height] of [[1366, 768], [1920, 1080], [2560, 1440]]) {
          const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1.25 });
          try { matrix.push(await observe(await context.newPage(), url, `${channel}-five-rows-${width}x${height}`)); }
          finally { await context.close(); }
        }
        report[channel] = { browser: browser.version(), bounds, maximized, matrix };
      } finally { await browser.close(); }
    }
    await fs.writeFile(`${out}/visual.json`, JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
