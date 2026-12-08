/* Edge 桌面回归。随机环回地址、临时浏览器配置和合成工作台。 */
const assert = require('node:assert/strict');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

async function caseAtScrollbarBoundary(page) {
  assert.equal(await page.locator('tbody tr[data-row]').count(), 5);
  assert.equal(await page.locator('#btn-toggle-search').getAttribute('aria-expanded'), 'true');
  const geometry = await page.evaluate(async () => {
    const wrap = document.querySelector('#table-wrap');
    const host = document.querySelector('#table-host');
    const table = host.querySelector('table');
    Object.assign(wrap.style, { flex: 'none', width: '890.4px', height: '203.8px' });
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    for (let frame = 0; frame < 12; frame++) await nextFrame();
    const results = new Map();
    const writes = new MutationObserver(records => { mutations += records.length; });
    let mutations = 0;
    writes.observe(table, { attributes: true, subtree: true, attributeFilter: ['style'] });
    try {
      for (let frame = 0; frame < 30; frame++) {
        await nextFrame();
        const values = {
          port: [wrap.clientWidth, wrap.clientHeight],
          extent: [wrap.scrollWidth, wrap.scrollHeight],
          available: host.getBoundingClientRect().width,
          table: table.getBoundingClientRect().width,
          columns: [...table.querySelectorAll('col')].map(col => col.style.width),
        };
        results.set(JSON.stringify(values), values);
      }
    } finally { writes.disconnect(); }
    return { dpr: devicePixelRatio, states: [...results.values()], mutations };
  });
  assert.equal(geometry.dpr, 1.25);
  assert.equal(geometry.states.length, 1, JSON.stringify(geometry));
  assert.equal(geometry.mutations, 0);
  const [state] = geometry.states;
  assert.ok(state.table <= state.available);
  assert.equal(state.port[0], state.extent[0]);
  assert.ok(state.extent[1] > state.port[1], JSON.stringify(state));
  return state;
}

async function checkBothScrollAxes(page) {
  const observed = await page.evaluate(async () => {
    const { addRow } = await import('/src/ui/model.ts');
    for (let count = 0; count < 5; count++) addRow({ name: '合成滚动样本' });
    const wrap = document.querySelector('#table-wrap');
    Object.assign(wrap.style, { width: '520.4px', height: '203.8px' });
    const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));
    await nextFrame();
    await nextFrame();
    wrap.scrollTo(0, 0);
    const head = wrap.querySelector('th[data-col="name"]');
    const stickyCell = wrap.querySelector('tbody .td--first');
    const top = head.getBoundingClientRect().top;
    const left = stickyCell.getBoundingClientRect().left;
    wrap.scrollTo(80, 90);
    await nextFrame();
    return { rows: wrap.querySelectorAll('tbody tr[data-row]').length, scroll: [wrap.scrollLeft, wrap.scrollTop],
      topChange: head.getBoundingClientRect().top - top, leftChange: stickyCell.getBoundingClientRect().left - left };
  });
  assert.equal(observed.rows, 10);
  assert.ok(observed.scroll.every(offset => offset > 0), JSON.stringify(observed));
  assert.ok(Math.abs(observed.topChange) < 1);
  assert.ok(Math.abs(observed.leftChange) < 1);
}

(async () => {
  const vite = await import('vite');
  const server = await vite.createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  try {
    const browser = await playwright.chromium.launch({
      channel: 'msedge', headless: false, args: ['--force-device-scale-factor=1.25'],
    });
    try {
      const page = await browser.newPage({ viewport: { width: 1344, height: 630 }, deviceScaleFactor: 1.25 });
      const errors = [];
      page.on('pageerror', error => errors.push(String(error)));
      await page.goto('http://127.0.0.1:' + server.httpServer.address().port);
      await page.locator('.dose-table').waitFor();
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => {
        const wrap = document.querySelector('#table-wrap');
        return wrap && wrap.scrollWidth === wrap.clientWidth;
      });
      const geometry = await caseAtScrollbarBoundary(page);
      await checkBothScrollAxes(page);
      assert.deepEqual(errors, []);
      console.log(JSON.stringify({ edge: browser.version(), geometry, bothScrollAxes: true, stickyHeaderAndFirstColumn: true }));
    } finally { await browser.close(); }
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
