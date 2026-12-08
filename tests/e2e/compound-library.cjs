const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { importFile, playwright, ready, readDownload, saved } = require('./inventory-management.cjs');
const { origin, choose, navigate, processServer, isolatedContext, legacyPage, verifyLegacy } = require('./inventory-release.cjs');

const action = (page, name) => page.locator('[data-catalog="' + name + '"]');
const field = (page, name) => page.locator('#catalog-custom [name="' + name + '"]');
const status = (page, phrase) => page.locator('#catalog-status').filter({ hasText: phrase }).waitFor();
const inputFile = (name, text) => ({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
const row = page => page.locator('tbody tr[data-row="r2"]');
const openToolbox = async (page, selector) => {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator(selector).click();
};
const downloadFull = page => readDownload(page, () => openToolbox(page, '#btn-backup-full-export'));

function confirm(page, click, accept = true) {
  const waiting = page.waitForEvent('dialog').then(dialog => accept ? dialog.accept() : dialog.dismiss());
  return Promise.all([waiting, click()]);
}

async function restore(page, json) {
  await choose(page, json);
  await page.locator('#backup-ack').check();
  await page.locator('#backup-confirm').click();
  await page.locator('#backup-preview').waitFor({ state: 'hidden' });
  assert.doesNotMatch(await page.locator('#backup-status').textContent(), /失败/);
}

async function open(page, query) {
  await openToolbox(page, '#btn-compound-library');
  await page.locator('#catalog-query').fill(query);
  await page.locator('#catalog-results button[data-compound-id]').first().waitFor({ state: 'visible' });
}

async function closure(page, screenshot, production = false) {
  const fixture = {
    name: 'synthetic-catalog-bottles.csv', mimeType: 'text/csv',
    buffer: Buffer.from('名称,瓶号,位置\n合成库存甲,CAT-A,合成柜 A\n合成库存乙,CAT-B,合成柜 B'),
  };
  await importFile(page, fixture, production);
  await page.locator('#reaction-name').fill('合成化合物库回归');
  await row(page).locator('input[data-field="name"]').fill('合成手填名称');
  await row(page).locator('input[data-field="eq"]').fill('1.75');
  assert.equal(await row(page).getAttribute('data-selected'), 'true');
  await saved(page);
  const results = page.locator('#catalog-results');
  await open(page, 'TEA');
  for (const id of ['pubchem:8471', 'pubchem:7618']) {
    assert.equal(await results.locator('button[data-compound-id="' + id + '"]').count(), 1);
  }
  await page.locator('#catalog-regulation').selectOption('hazardous');
  assert.equal(await results.locator('button[data-compound-id="pubchem:7618"]').count(), 0);
  await page.locator('#catalog-regulation').selectOption('');
  await results.locator('button[data-compound-id="pubchem:8471"]').click();
  await page.locator('#catalog-detail').getByText(/危险化学品.*1915/).waitFor();
  if (screenshot) await page.screenshot({ path: screenshot });
  assert.equal(await page.locator('#catalog-density').isChecked(), true);
  await action(page, 'fill').click();
  await page.locator('#compound-library').waitFor({ state: 'hidden' });
  assert.equal(await row(page).locator('input[data-field="name"]').inputValue(), '合成手填名称');
  assert.equal(await row(page).locator('input[data-field="eq"]').inputValue(), '1.75');
  const addedFillRow = page.locator('tbody tr[data-row]').last();
  assert.equal(await addedFillRow.locator('input[data-field="name"]').inputValue(), '三乙胺');
  await addedFillRow.locator('.catalog-hazard').waitFor();
  await open(page, '121-44-8');
  await results.locator('button[data-compound-id="pubchem:8471"]').click();
  for (const label of ['CAT-A', 'CAT-B']) {
    const option = page.locator('#catalog-bottles option').filter({ hasText: label });
    await option.waitFor({ state: 'attached' });
    await page.locator('#catalog-bottles').selectOption(await option.getAttribute('value'));
    await confirm(page, () => action(page, 'link').click());
    await status(page, '已关联库存瓶');
  }
  await page.locator('#catalog-detail').getByText(/2 瓶.*合成柜 A.*合成柜 B|2 瓶.*合成柜 B.*合成柜 A/).waitFor();
  await action(page, 'fill-bottle').click();
  await page.locator('#compound-library').waitFor({ state: 'hidden' });
  const bottleRow = page.locator('tbody tr[data-row]').last();
  const bottleRowId = await bottleRow.getAttribute('data-row');
  assert.equal(await bottleRow.locator('input[data-field="name"]').inputValue(), '三乙胺');
  assert.equal(await row(page).locator('input[data-field="name"]').inputValue(), '合成手填名称');
  assert.equal(await row(page).locator('input[data-field="eq"]').inputValue(), '1.75');
  await bottleRow.locator('.catalog-hazard').waitFor();
  await saved(page);

  await open(page, '三乙胺');
  await action(page, 'new').click();
  await field(page, 'nameZh').fill('合成自定义库甲');
  await field(page, 'nameEn').fill('Synthetic compound catalog A');
  await field(page, 'aliases').fill('合成别名甲');
  await field(page, 'categories').fill('合成分类');
  await field(page, 'mw').fill('168.2');
  await field(page, 'reference').fill('独立合成夹具');
  const submit = () => page.locator('#catalog-custom button[type="submit"]').click();
  await submit();
  await status(page, '已保存自定义化合物');
  await action(page, 'edit').click();
  await field(page, 'reference').fill('独立合成校对');
  await submit();
  await status(page, '已保存自定义化合物');
  const custom = await readDownload(page, () => action(page, 'export').click());
  assert.equal(JSON.parse(custom).compounds[0].dataSources[0].reference, '独立合成校对');
  const customUpload = () => page.locator('#catalog-import').setInputFiles(inputFile('synthetic-custom.json', custom));
  await customUpload();
  await status(page, '发现 1 项冲突');
  assert.equal(await action(page, 'commit-import').isDisabled(), true);
  await confirm(page, () => action(page, 'remove').click());
  await status(page, '已删除自定义化合物');
  await customUpload();
  await status(page, '待导入 1 条');
  await action(page, 'commit-import').click();
  await status(page, '自定义库已导入');
  await page.locator('#catalog-query').fill('168.2');
  assert.match(await results.locator('button[data-compound-id]').first().textContent(), /合成自定义库甲[\s\S]*偏差 0.000/);
  await action(page, 'close').click();

  await page.reload();
  await ready(page);
  assert.equal(await row(page).locator('input[data-field="name"]').inputValue(), '合成手填名称');
  assert.equal(await page.locator(`tbody tr[data-row="${bottleRowId}"] input[data-field="name"]`).inputValue(), '三乙胺');
  const full = await downloadFull(page);
  const { data, formatVersion } = JSON.parse(full);
  assert.ok(formatVersion >= 5, `完整备份格式版本应 >= 5，实测 ${formatVersion}`);
  const preservedR2 = data.reaction.reagents.find(reagent => reagent.id === 'r2');
  assert.equal(preservedR2.name, '合成手填名称');
  assert.equal(preservedR2.eq, 1.75);
  assert.equal(preservedR2.purity, 100);
  const filled = data.reaction.reagents.find(reagent => reagent.id === bottleRowId);
  assert.equal(filled.compoundReference.id, 'pubchem:8471');
  assert.equal(filled.bottle, 'CAT-B');
  assert.ok(filled.density > 0.7 && filled.density < 0.8);
  assert.equal(data.inventory.items.filter(item => item.compoundId === 'pubchem:8471').length, 2);
  assert.equal(data.inventory.compounds.filter(compound => compound.catalogCategories).length, 1);
  const reaction = await readDownload(page, () => openToolbox(page, '#btn-backup-export'));
  assert.ok(JSON.parse(reaction).formatVersion >= 4);
  await open(page, '三乙胺');
  await results.locator('button[data-compound-id="pubchem:8471"]').click();
  const bottle = page.locator('#catalog-bottles option').filter({ hasText: 'CAT-A' });
  await bottle.waitFor({ state: 'attached' });
  await page.locator('#catalog-bottles').selectOption(await bottle.getAttribute('value'));
  await confirm(page, () => action(page, 'unlink').click());
  await status(page, '已解除库存关联');
  await page.locator('#catalog-detail').getByText(/1 瓶.*合成柜 B/).waitFor();
  await action(page, 'close').click();
  await restore(page, full);
  const after = JSON.parse(await downloadFull(page)).data;
  assert.deepEqual(after.inventory.items, data.inventory.items);
  assert.deepEqual(after.inventory.compounds, data.inventory.compounds);
  assert.deepEqual(after.reaction.reagents, data.reaction.reagents);
  return { full, reaction };
}

async function run(legacyZip, evidenceFile) {
  const vite = await import('vite');
  const startLegacy = () => processServer(process.execPath, ['serve-offline.mjs'], path.resolve(legacyZip));
  const states = [], evidence = [];
  let stop;
  try {
    stop = await startLegacy();
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      const state = { browser, channel };
      states.push(state);
      state.context = await isolatedContext(browser);
      const page = await legacyPage(state.context);
      state.previous = await download(page);
      await page.close();
    }
    await stop();
    stop = undefined;
    const server = await vite.preview({ preview: { host: '127.0.0.1', port: 4173, strictPort: true } });
    stop = () => new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
    for (const state of states) {
      const page = await state.context.newPage();
      await navigate(page);
      await verifyLegacy(page);
      await restore(page, state.previous);
      await verifyLegacy(page);
      await page.close();
      const isolated = await isolatedContext(state.browser);
      try {
        const candidate = await isolated.newPage();
        const errors = [], external = [];
        candidate.on('pageerror', error => errors.push(error.message));
        candidate.on('request', request => { if (/^https?:/.test(request.url()) && new URL(request.url()).origin !== origin) external.push(request.url()); });
        await navigate(candidate);
        const screenshot = evidenceFile && state.channel === 'msedge' ? evidenceFile.replace(/\.json$/i, '') + '-catalog.png' : undefined;
        state.backups = await closure(candidate, screenshot);
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
      } finally { await isolated.close(); }
    }
    await stop();
    stop = undefined;
    stop = await startLegacy();
    for (const state of states) {
      const downgraded = await state.context.newPage();
      await navigate(downgraded);
      await downgraded.locator('#save-status[data-state=failed]').filter({ hasText: '数据库版本较新' }).waitFor();
      await downgraded.close();
      const oldProfile = await isolatedContext(state.browser);
      const page = await legacyPage(oldProfile);
      for (const backup of [state.backups.full, state.backups.reaction]) {
        await choose(page, backup);
        await page.locator('#backup-status').filter({ hasText: /不支持的备份版本/ }).waitFor({ state: 'attached' });
        assert.equal(await page.locator('#backup-preview').isVisible(), false);
        await verifyLegacy(page);
      }
      const after = JSON.parse(await download(page)).data.inventory;
      assert.deepEqual(after.items, JSON.parse(state.previous).data.inventory.items);
      evidence.push({ browser: state.channel, version: state.browser.version(), priorRelease: path.basename(legacyZip),
        fixedOrigin: origin, searchAndConfirmedFill: true, independentBottles: true, customCrudAndBatch: true,
        fullRestore: true, upgradeAndSafeDowngrade: true, externalRequests: 0 });
      await oldProfile.close();
    }
    const json = JSON.stringify(evidence, null, 2) + '\n';
    if (evidenceFile) await fs.writeFile(evidenceFile, json, { flag: 'wx' });
    console.log(json);
  } finally {
    await Promise.all(states.map(state => state.browser.close()));
    await stop?.();
  }
}

async function runStandalone() {
  const vite = await import('vite');
  const server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  const url = 'http://127.0.0.1:' + server.httpServer.address().port;
  const evidence = [];
  try {
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      const context = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
      const errors = [], external = [];
      await context.route('**/*', route => {
        const reqUrl = route.request().url();
        if (!/^https?:/.test(reqUrl) || new URL(reqUrl).origin === url) return route.continue();
        external.push(reqUrl);
        return route.abort();
      });
      try {
        const page = await context.newPage();
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(url);
        await ready(page);
        await closure(page, undefined, false);
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        evidence.push({ browser: channel, version: browser.version(), searchAndConfirmedFill: true,
          independentBottles: true, customCrudAndBatch: true, fullRestore: true, externalRequests: 0 });
      } finally { await context.close(); await browser.close(); }
    }
    console.log(JSON.stringify(evidence, null, 2));
  } finally { await server.close(); }
}

if (!process.argv[2]) {
  runStandalone().catch(error => { console.error(error); process.exitCode = 1; });
} else {
  run(process.argv[2], process.argv[3]).catch(error => { console.error(error); process.exitCode = 1; });
}
