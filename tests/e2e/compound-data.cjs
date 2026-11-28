const assert = require('node:assert/strict');
const { playwright, ready, saved } = require('./inventory-management.cjs');

const action = (page, name) => page.locator('[data-catalog="' + name + '"]');
const match = (page, id) => page.locator('#catalog-results option[value="' + id + '"]');
const candidate = (page, text) => page.locator('#catalog-results option').filter({ hasText: text });
const input = (page, field) => page.locator('tr[data-row="r2"] input[data-field="' + field + '"]');

async function verify(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1500, height: 850 } });
  const external = [], errors = [];
  await context.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  page.on('request', request => {
    if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== url) external.push(request.url());
  });
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(url);
    await ready(page);
    await page.locator('#preset-select').selectOption('liquid');
    await input(page, 'eq').fill('1.75');
    await page.locator('#btn-compound-library').click();
    const query = page.locator('#catalog-query');
    await query.fill('DIPEA');
    await match(page, 'pubchem:81531').waitFor({ state: 'attached' });
    await query.fill('EDCI');
    for (const id of ['pubchem:15908', 'pubchem:2723939']) await match(page, id).waitFor({ state: 'attached' });
    await query.fill('六水合氯化镁');
    await candidate(page, '六水合氯化镁').waitFor({ state: 'attached' });
    await page.locator('#catalog-regulation').selectOption('ghs');
    await query.fill('16940-66-2');
    await match(page, 'pubchem:4311764').waitFor({ state: 'attached' });
    await page.locator('#catalog-detail').getByText(/公安部公布的主要燃爆危险性分类/).waitFor();
    await page.locator('#catalog-regulation').selectOption('');
    await query.fill('64-17-5');
    await page.locator('#catalog-results').selectOption('pubchem:702');
    await page.locator('#catalog-detail').getByText(/参考密度.*g\/mL.*°C.*纯物质液相/).waitFor();
    await page.locator('#catalog-density').check();
    const confirmed = page.waitForEvent('dialog').then(dialog => dialog.accept());
    await Promise.all([confirmed, action(page, 'fill').click()]);
    assert.equal(await input(page, 'name').inputValue(), '乙醇');
    const density = Number(await input(page, 'density').inputValue());
    assert.ok(density > 0.78 && density < 0.80);
    assert.equal(await input(page, 'eq').inputValue(), '1.75');
    await saved(page);
    await page.reload();
    await ready(page);
    assert.equal(Number(await input(page, 'density').inputValue()), density);
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

(async () => {
  const server = await (await import('vite')).preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  const url = 'http://127.0.0.1:' + server.httpServer.address().port;
  try {
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      try {
        await verify(browser, url);
        console.log(JSON.stringify({ browser: channel, version: browser.version(), dataRegression: 'PASS', externalRequests: 0 }));
      } finally { await browser.close(); }
    }
  } finally { await new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve())); }
})().catch(error => { console.error(error); process.exitCode = 1; });
