const assert = require('node:assert/strict');
const { selectColumnPreset } = require('./workbench-controls.cjs');
const { importFile, playwright, ready, saved } = require('./inventory-management.cjs');

const action = (page, name) => page.locator('[data-catalog="' + name + '"]');
const match = (page, id) => page.locator('#catalog-results button[data-compound-id="' + id + '"]');
const candidate = (page, text) => page.locator('#catalog-results button[data-compound-id]').filter({ hasText: text });
const input = (page, field) => page.locator('tr[data-row="r2"] input[data-field="' + field + '"]');
const openCatalog = async page => {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator('#btn-compound-library').click();
};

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
    await selectColumnPreset(page, 'liquid');
    await input(page, 'eq').fill('1.75');
    await openCatalog(page);
    const query = page.locator('#catalog-query');
    await query.fill('DIPEA');
    await match(page, 'pubchem:81531').waitFor({ state: 'visible' });
    await query.fill('EDCI');
    for (const id of ['pubchem:15908', 'pubchem:2723939']) await match(page, id).waitFor({ state: 'visible' });
    await query.fill('六水合氯化镁');
    await candidate(page, '六水合氯化镁').waitFor({ state: 'visible' });
    await page.locator('#catalog-regulation').selectOption('ghs');
    await query.fill('16940-66-2');
    await match(page, 'pubchem:4311764').waitFor({ state: 'visible' });
    await match(page, 'pubchem:4311764').click();
    await page.locator('#catalog-detail').getByText(/公安部公布的主要燃爆危险性分类/).waitFor();
    await page.locator('#catalog-regulation').selectOption('');
    await query.fill('64-17-5');
    await match(page, 'pubchem:702').click();
    await page.locator('#catalog-detail').getByText(/参考密度[\s\S]*g\/mL[\s\S]*°C/).waitFor();
    await page.locator('#catalog-detail').getByText(/纯物质液相/).waitFor();
    assert.equal(await page.locator('#catalog-density').isChecked(), true);
    await action(page, 'fill').click();
    await page.locator('#compound-library').waitFor({ state: 'hidden' });
    const ethanolRow = page.locator('tbody tr[data-row]').last();
    const ethanolRowId = await ethanolRow.getAttribute('data-row');
    assert.equal(await ethanolRow.locator('input[data-field="name"]').inputValue(), '乙醇');
    const density = Number(await ethanolRow.locator('input[data-field="density"]').inputValue());
    assert.ok(density > 0.78 && density < 0.80);
    assert.equal(await input(page, 'eq').inputValue(), '1.75');
    await saved(page);
    await page.reload();
    await ready(page);
    assert.equal(Number(await page.locator(`tr[data-row="${ethanolRowId}"] input[data-field="density"]`).inputValue()), density);
    await importFile(page, {
      name: 'synthetic-catalog-expansion.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('名称,瓶号,位置\n合成扩库样本,CD2-SYN,合成测试柜'),
    }, false);
    await input(page, 'eq').click();
    assert.equal(await page.locator('tr[data-row="r2"]').getAttribute('data-selected'), 'true');
    await openCatalog(page);
    const expandedId = 'chebi:63921';
    for (const [term, reason] of [
      ['2-丁氧基乙醇', /名称或别名/],
      ['2-butoxyethanol', /名称或别名/],
      ['乙二醇单丁醚', /名称或别名/],
      ['111-76-2', /CAS/],
      ['C6H14O2', /分子式/],
      ['118.176', /偏差 0.000/],
    ]) {
      await query.fill(term);
      const result = match(page, expandedId).filter({ hasText: reason });
      await result.waitFor({ state: 'visible' });
    }
    await match(page, expandedId).click();
    const bottle = page.locator('#catalog-bottles option').filter({ hasText: 'CD2-SYN' });
    await bottle.waitFor({ state: 'attached' });
    await page.locator('#catalog-bottles').selectOption(await bottle.getAttribute('value'));
    await Promise.all([page.waitForEvent('dialog').then(dialog => dialog.accept()), action(page, 'link').click()]);
    await page.locator('#catalog-status').filter({ hasText: /已关联库存瓶/ }).waitFor();
    await action(page, 'fill-bottle').click();
    await page.locator('#compound-library').waitFor({ state: 'hidden' });
    const bottleRow = page.locator('tbody tr[data-row]').last();
    const bottleRowId = await bottleRow.getAttribute('data-row');
    assert.equal(await bottleRow.locator('input[data-field="name"]').inputValue(), '2-丁氧基乙醇');
    await saved(page);
    assert.equal(Number(await bottleRow.locator('input[data-field="mw"]').inputValue()), 118.176);

    await openCatalog(page);
    await action(page, 'new').click();
    const custom = name => page.locator('#catalog-custom [name="' + name + '"]');
    await custom('nameZh').fill('合成扩库自定义样本');
    await custom('nameEn').fill('Synthetic catalogue compatibility');
    await custom('aliases').fill('合成扩库别名');
    await custom('mw').fill('167.223');
    await custom('reference').fill('自动化合成测试数据');
    await page.locator('#catalog-custom button[type="submit"]').click();
    await page.locator('#catalog-status').filter({ hasText: /已保存自定义化合物/ }).waitFor();
    await action(page, 'close').click();
    await page.reload();
    await ready(page);
    assert.equal(Number(await page.locator(`tr[data-row="${bottleRowId}"] input[data-field="mw"]`).inputValue()), 118.176);
    await openCatalog(page);
    await query.fill('合成扩库别名');
    await candidate(page, '合成扩库自定义样本').waitFor({ state: 'visible' });
    await query.fill('111-76-2');
    await match(page, expandedId).click();
    await page.locator('#catalog-detail').getByText(/1 瓶.*合成测试柜/).waitFor();
    assert.deepEqual(external, []);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

(async () => {
  const vite = await import('vite');
  const server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  const url = 'http://127.0.0.1:' + server.httpServer.address().port;
  try {
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      try {
        await verify(browser, url);
        console.log(JSON.stringify({ browser: channel, version: browser.version(), dataRegression: 'PASS', externalRequests: 0 }));
      } finally { await browser.close(); }
    }
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
