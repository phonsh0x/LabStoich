// APP-FIX-001. Only synthetic records on an ephemeral loopback origin.
const assert = require('node:assert/strict');
const { selectColumnPreset } = require('./workbench-controls.cjs');
const path = require('node:path');
const fs = require('node:fs/promises');
const { read, utils } = require('xlsx');
let pw;
try { pw = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }

const saved = page => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
const field = (page, id, name) => page.locator('tr[data-row="' + id + '"] [data-field="' + name + '"]');
const action = (page, name) => page.locator('[data-action="' + name + '"]');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const reload = async page => { await saved(page); await page.reload(); await saved(page); };
async function prepare(page) {
  await selectColumnPreset(page, 'solution');
  for (const [name, v] of Object.entries({name: '模拟基准', mw: '100', actual: '100', purity: '100', eq: '1'})) {
    await field(page, 'r1', name).fill(v);
  }
  await saved(page);
}

async function importCsv(page, text) {
  await page.locator('#toolbox-menu > summary').click();
  await page.locator('#btn-import').click();
  await page.locator('#wizard-file').setInputFiles({
    name: 'synthetic.csv', mimeType: 'text/csv', buffer: Buffer.from('\uFEFF' + text),
  });
  await action(page, 'quick-commit').click();
  await page.locator('[data-quick-health]').waitFor();
}

async function inventory(page) {
  return page.evaluate(async () => {
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { workbenchDatabaseName } = await import('/src/ui/import/access.ts');
    if (workbenchDatabaseName() !== 'labstoich-import-ui-test-v2') throw Error('隔离库不可用');
    const data = await createInventoryRepository(indexedDB, workbenchDatabaseName()).readInventoryArchive();
    return Object.fromEntries(data.items.map(item => {
      const c = data.compounds.find(row => row.compoundId === item.compoundId);
      return [item.bottleNumber, { mw: c?.averageMolarMass?.value, cas: c?.cas,
        source: c?.dataSources.at(-1)?.reference, density: data.densityBindings.some(d => d.inventoryItemId === item.inventoryItemId) }];
    }));
  });
}

async function backupBasis(page) {
  if (!await page.locator('#toolbox-menu').evaluate(menu => menu.open)) await page.locator('#toolbox-menu > summary').click();
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#btn-backup-full-export').click()]);
  const { data } = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
  const record = data.workspace.records.find(item => item.id === data.workspace.head.activeId);
  return record.experiment.yieldSetup;
}

async function exportRows(page) {
  const menu = button(page, '反应操作').first();
  if (!await menu.isVisible()) await page.locator('#toggle-project-panel').click();
  await menu.click();
  await page.locator('.ps-context-menu').getByRole('menuitem', { name: '导出 Excel', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '导出 Excel' });
  await dialog.locator('[name=amount]').selectOption('both');
  await dialog.locator('[name=experiment]').selectOption('yes');
  const [download] = await Promise.all([page.waitForEvent('download'), button(dialog, '下载 .xlsx').click()]);
  const book = read(await fs.readFile(await download.path()), { type: 'buffer' });
  return utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1 });
}

const cases = {
  async F1(page) {
    await prepare(page);
    const open = async () => {
      await button(page.locator('#detail-panel'), '商品溶液投料').click();
      const dialog = page.getByRole('dialog', { name: /商品溶液投料 ·/ });
      await dialog.locator('[name=unit]').selectOption('g/L');
      await dialog.locator('[name=concentration]').fill('100');
      await dialog.locator('[name=targetUnit]').selectOption('solute-mg');
      await dialog.locator('[name=target]').fill('50');
      return dialog;
    };
    await field(page, 'r4', 'mw').fill('');
    const dialog = await open();
    await button(dialog, '应用到当前行').click();
    assert.ok(await dialog.isVisible(), '缺少 MW 不得丢弃目标并关闭');
    assert.match(await dialog.innerText(), /摩尔质量/);
    assert.equal(await dialog.locator('[name=target]').inputValue(), '50');
    await page.keyboard.press('Escape');
    await field(page, 'r4', 'mw').fill('100');
    await button(await open(), '应用到当前行').click();
    await reload(page);
    assert.equal(await field(page, 'r4', 'eq').inputValue(), '0.5');
    assert.match(await page.locator('tr[data-row=r4] [data-col=dose]').innerText(), /500\.00\s*微升/);
  },

  async F2(page) {
    await prepare(page);
    const open = () => page.locator('#btn-reaction-yield').click();
    const save = async () => {
      await button(page, '保存实验详情').click();
      await page.locator('.ls-yield-panel').waitFor({state:'hidden'});
      await saved(page);
    };
    const output = page.locator('.ls-yield-panel output');
    await open();
    await page.locator('[name=productMw]').fill('100');
    await page.locator('[name=productMass]').fill('50');
    assert.match(await output.innerText(), /分离产率：50 %/);
    await save();
    const original = await backupBasis(page);
    assert.equal(original.reactants[0].effectiveMmol, 1);
    await field(page, 'r1', 'actual').fill('200');
    await reload(page);
    assert.deepEqual(await backupBasis(page), original);
    const before = await exportRows(page);
    assert.ok(before.some(row => row[0] === '自动产率待确认'));
    assert.ok(!before.some(row => row[0] === '自动分离产率（%）'));
    await open();
    assert.match(await output.innerText(), /重新确认/);
    assert.doesNotMatch(await output.innerText(), /50 %/);
    await button(page, '调整计量系数').click();
    await button(page, '确认应用').click();
    await page.locator('[name=productCoefficient]').waitFor({state:'hidden'});
    assert.match(await output.innerText(), /分离产率：25 %/);
    await save();
    await reload(page);
    assert.equal((await backupBasis(page)).reactants[0].effectiveMmol, 2);
    const after = await exportRows(page);
    assert.equal(after.find(row => row[0] === '计量原料')[2], 2);
    assert.equal(after.find(row => row[0] === '自动分离产率（%）')[1], 25);
  },

  async F3(page) {
    await importCsv(page, '名称,CAS,瓶号\n乙醇,67-64-1,LAB-01\n乙醇,64-17-5,LAB-02');
    await action(page, 'quick-catalog-match').click();
    await action(page, 'quick-catalog-apply').waitFor();
    const health = await page.locator('[data-quick-health]').innerText();
    assert.match(health, /LAB-01/);
    assert.match(health, /冲突/);
    assert.match(health, /LAB-02/);
    // 在预览和应用之间模拟一次独立的已提交库存变更。
    await page.evaluate(async () => {
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { ISOLATED_IMPORT_DATABASE, openImportAccess } = await import('/src/ui/import/access.ts');
      const access = openImportAccess();
      if (!access.isolated || !access.canWrite) throw Error('隔离写入不可用');
      const { compound } = await import('/tests/storage/inventory-fixtures.ts');
      const repo = createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE);
      await repo.writeInventory({expectedInventoryRevision: await repo.getInventoryRevision(), addCompounds: [compound('independent', '67-56-1')]});
    });
    await action(page, 'quick-catalog-apply').click();
    await page.getByText(/库存已变化，请重新匹配/).waitFor();
    assert.equal((await inventory(page))['LAB-02'].mw, undefined);
    await action(page, 'quick-catalog-match').click();
    await action(page, 'quick-catalog-apply').click();
    await page.getByText(/已从内置化合物库补全/).waitFor();
    await reload(page);
    const data = await inventory(page);
    assert.equal(data['LAB-01'].mw, undefined);
    assert.equal(data['LAB-01'].density, false);
    assert.equal(data['LAB-02'].mw, 46.07);
    assert.equal(data['LAB-02'].density, true);
  },

  async F4(page) {
    await importCsv(page, '名称,CAS,瓶号\n模拟样品,67-64-1,A-01\n模拟样品,64-17-5,A-02');
    const input = page.locator('#quick-ai-paste');
    await input.fill(JSON.stringify([{name:'模拟样品',mw:46.07}]));
    await action(page, 'quick-ai-parse').click();
    assert.match(await page.locator('[data-ai-preview]').innerText(), /同名/);
    assert.ok(await action(page, 'quick-ai-apply').isDisabled());
    await input.fill(JSON.stringify([{name:'模拟样品',cas:'64-17-5',mw:46.07}]));
    await action(page, 'quick-ai-parse').click();
    assert.match(await page.locator('[data-ai-preview] .quick-backfill-list').innerText(), /A-02/);
    await input.fill(JSON.stringify([{name:'模拟样品',cas:'64-17-5',mw:46.07}]) + ' ');
    assert.equal(await page.locator('[data-ai-preview]').count(), 0, '编辑粘贴结果后旧预览必须失效');
    await action(page, 'quick-ai-parse').click();
    await action(page, 'quick-ai-apply').click();
    await page.getByText(/已通过离线粘贴补全/).waitFor();
    await reload(page);
    const data = await inventory(page);
    assert.equal(data['A-01'].mw, undefined);
    assert.equal(data['A-02'].mw, 46.07);
    assert.doesNotMatch(data['A-02'].source, /已人工核对/);
  },

  async F5(page) {
    const add = async name => {
      await page.locator('#btn-add-row').click();
      await page.locator('tr[data-row] [data-field=name]').last().fill(name);
      await saved(page);
    };
    await add('模拟旧行');
    await reload(page);
    await page.locator('tr[data-row] [data-action=delete-row]').last().click();
    await saved(page);
    await add('模拟新行');
    await page.locator('#btn-undo-delete-top').click();
    const rows = page.locator('tr[data-row]');
    const ids = await rows.evaluateAll(nodes => nodes.map(node => node.dataset.row));
    assert.equal(new Set(ids).size, 7);
    await field(page, ids[6], 'name').fill('模拟新行更新');
    await reload(page);
    assert.equal(await field(page, ids[5], 'name').inputValue(), '模拟旧行');
    assert.equal(await field(page, ids[6], 'name').inputValue(), '模拟新行更新');
    assert.match(await rows.first().locator('[data-col=mmol]').innerText(), /2\.000/);
  },

  async F6(page) {
    await prepare(page);
    await importCsv(page, '名称,位置,瓶号\n模拟基准,A10,MOCK10\n模拟基准,A1,MOCK01');
    await action(page, 'quick-done').click();
    await page.locator('#btn-query-locations').click();
    const inspect = () => page.evaluate(async () => {
      const { state } = await import('/src/ui/model.ts');
      const { bottle, note } = state.rows[0];
      return { bottle, note };
    });
    const original = (await inspect()).note;
    for (const [bottle, location] of [['MOCK10', 'A10'], ['MOCK01', 'A1'], ['MOCK01', 'A1'], ['MOCK10', 'A10']]) {
      const card = page.locator('[data-location-row="0"] .locator-bottle').filter({hasText:bottle});
      await card.locator('[data-fill-bottle]').click();
      await saved(page);
      assert.deepEqual(await inspect(), {bottle, note: original + '；库位：' + location});
    }
    await reload(page);
    assert.deepEqual(await inspect(), {bottle:'MOCK10', note: original + '；库位：A10'});
  },

  async F7(page) {
    // 浏览器报告离线，但本机服务仍可达。每次重载都清除页面内的候选索引。
    const client = await page.context().newCDPSession(page);
    for (const [fieldName, term] of [['name', '乙醇'], ['mw', '46.07']]) {
      const values = [];
      for (const offline of [true, false]) {
        await client.send('Network.overrideNetworkState', {offline, latency:0, downloadThroughput:-1, uploadThroughput:-1});
        await reload(page);
        assert.equal(await page.evaluate(() => navigator.onLine), !offline);
        await field(page, 'r1', fieldName).fill(term);
        const names = page.locator('#mw-predict-popover .mw-predict-name');
        await names.first().waitFor({timeout:5000});
        values.push(await names.allInnerTexts());
        assert.ok(values.at(-1).includes('乙醇'));
        await field(page, 'r1', fieldName).press('Escape');
      }
      assert.deepEqual(values[0], values[1]);
    }
  },
};

async function run() {
  const { createServer, preview } = await import('vite');
  const channel = process.argv[2] || 'chrome';
  const production = process.argv[3] === '--production';
  const options = {host:'127.0.0.1',port:0,strictPort:true};
  const server = production
    ? await preview({preview:options})
    : await createServer({mode:'import-ui-test', server:{...options,hmr:false},
      optimizeDeps:{include:['papaparse','saxes','xlsx','openchemlib']}});
  let browser;
  try {
    if (!production) await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    assert.notEqual(new URL(origin).port, '4173');
    browser = await pw.chromium.launch({channel,headless:true});
    console.log(channel, browser.version(), production ? 'production' : 'import-ui-test');
    for (const [id, test] of Object.entries(cases)) {
      if (production && ['F3','F4','F6'].includes(id)) continue;
      const page = await browser.newPage({viewport:{width:1440,height:900},acceptDownloads:true});
      const errors = [];
      page.setDefaultTimeout(10000);
      page.on('pageerror', error => errors.push(error.message));
      await page.route('**/*', route => {
        const url = new URL(route.request().url());
        if (/^https?:/.test(url.protocol) && url.origin !== origin) {
          errors.push(url.origin);
          return route.abort();
        }
        return route.continue();
      });
      try {
        await page.goto(origin);
        await saved(page);
        await test(page);
        assert.deepEqual(errors, []);
        console.log(id, 'PASS');
      } catch (error) {
        console.error(id, error.message, errors);
        process.exitCode = 1;
      } finally { await page.context().close(); }
    }
  } finally {
    await browser?.close();
    await server.close();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
