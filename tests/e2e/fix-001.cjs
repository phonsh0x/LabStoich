const assert = require('node:assert/strict');
const { selectColumnPreset, selectDose } = require('./workbench-controls.cjs');
const fs = require('node:fs/promises');
const path = require('node:path');
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }

(async () => {
  let server;
  let targetUrl = process.argv[2];
  if (!targetUrl) {
    const { createServer } = await import('vite');
    server = await createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
    await server.listen();
    targetUrl = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const errors = [], external = [];
  const origin = new URL(targetUrl).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (/^https?:/.test(url.protocol) && url.origin !== origin) { external.push(route.request().url()); return route.abort(); }
    return route.continue();
  });
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  const row = id => page.locator(`tr[data-row="${id}"]`);
  const input = (id, field) => row(id).locator(`input[data-field="${field}"]`);
  const kind = id => row(id).locator('[data-purity-kind]');
  const cell = (id, col) => row(id).locator(`td[data-col="${col}"]`);
  const quantity = (id, col) => cell(id, col).locator('.q').innerText().then(value => value.replace(/\s/g, ''));
  const waitForSave = () => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');

  async function checkCase() {
    assert.deepEqual(await Promise.all(['r1', 'r2', 'r3'].map(id => quantity(id, 'mmol'))), ['5.051毫摩尔', '5.556毫摩尔', '7.576毫摩尔']);
    assert.deepEqual(await Promise.all(['r2', 'r3'].map(id => quantity(id, 'dose'))), ['1116.67毫克', '765.15毫克']);
    for (const id of ['r2', 'r3']) {
      assert.equal(await input(id, 'purity').inputValue(), '');
      assert.equal(await cell(id, 'dose').locator('[data-purity-assumption="missing"]').innerText(), '按 100% 估算');
    }
    assert.equal(await row('r1').locator('[data-purity-assumption]').count(), 0);
  }

  try {
    await page.goto(targetUrl);
    await page.locator('.dose-table').waitFor();
    await waitForSave();
    await selectColumnPreset(page, 'solution');
    await page.locator('#auto-unit').uncheck();
    await input('r1', 'mw').fill('198');
    await input('r1', 'actual').fill('1000');
    await input('r1', 'purity').fill('100');
    await input('r2', 'mw').fill('201');
    await input('r2', 'eq').fill('1.1');
    await input('r2', 'purity').fill('');
    await kind('r2').selectOption('unknown');
    await input('r3', 'mw').fill('101');
    await input('r3', 'eq').fill('1.5');
    await input('r3', 'purity').fill('');
    await selectDose(page, 'r3', 'mass');
    await checkCase();

    await waitForSave();
    await page.reload();
    await waitForSave();
    await page.locator('#auto-unit').uncheck();
    await checkCase();

    await page.locator('#toolbox-menu > summary').click();
    const downloading = page.waitForEvent('download');
    await page.locator('#btn-backup-export').click();
    const download = await downloading;
    const bytes = await fs.readFile(await download.path());
    const backup = JSON.parse(bytes);
    for (const [index, indicator] of [[1, 'unknown'], [2, 'mass-percent']]) {
      const reagent = backup.data.reaction.reagents[index];
      assert.equal(reagent.purity, null);
      assert.equal(reagent.rawInputs.purity, '');
      assert.equal(reagent.purityKind, indicator);
      assert.equal(Object.hasOwn(reagent, 'purityAssumption'), false);
    }

    await input('r2', 'purity').fill('bad');
    assert.equal(await quantity('r2', 'dose'), '—');
    assert.match(await row('r2').getAttribute('title'), /纯度.*数值无效/);
    await waitForSave();
    await page.reload();
    await waitForSave();
    assert.equal(await input('r2', 'purity').inputValue(), 'bad');
    assert.equal(await quantity('r2', 'dose'), '—');
    await page.locator('#backup-file').setInputFiles({ name: 'fixture.json', mimeType: 'application/json', buffer: bytes });
    await page.locator('#backup-confirm').click();
    await page.locator('#backup-preview').waitFor({ state: 'hidden' });
    await waitForSave();
    await page.locator('#auto-unit').uncheck();
    await checkCase();
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    await fs.mkdir('test-results/fix-001', { recursive: true });
    await page.screenshot({ path: 'test-results/fix-001/result.png', fullPage: true });
    console.log(JSON.stringify({ browser: await browser.version(), massMg: ['1116.67', '765.15'], checks: ['assumptions', 'autosave and reload', 'JSON export and restore', 'invalid text survives reload'], errors, external }, null, 2));
  } finally {
    await browser.close();
    if (server) await server.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
