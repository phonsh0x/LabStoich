const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }

const providedUrl = process.argv[2];
const out = 'test-results/search-001';

(async () => {
  let server = null;
  let url = providedUrl;
  if (!url) {
    const vite = await import('vite');
    server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
    await server.listen();
    url = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  const errors = [], external = [], checks = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const queryButton = page.locator('#btn-query-locations');
  const status = page.locator('#locator-status');
  const toggle = page.locator('#btn-toggle-search');
  const table = page.locator('#table-wrap');
  const search = page.locator('#search-input');
  const filter = page.locator('#locator-filter');
  const groups = page.locator('[data-location-row]');
  const group = index => page.locator(`[data-location-row="${index}"]`);
  const input = id => page.locator(`tr[data-row="${id}"] input[data-field="name"]`);
  const action = name => page.locator(`[data-locator-action="${name}"]`);
  const shot = name => page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  const ready = () => filter.waitFor({ state: 'visible' });
  async function query() {
    const start = performance.now();
    await queryButton.click();
    await ready();
    return +(performance.now() - start).toFixed(1);
  }

  try {
    await fs.mkdir(out, { recursive: true });
    await page.goto(url);
    await page.locator('.dose-table').waitFor();
    await query();
    assert.match(await status.innerText(), /没有可查询的库存.*找到 0 行/);
    assert.equal(await groups.count(), 5);
    await shot('empty-inventory');
    checks.push('正式库存为空时显示空态及反应行统计');

    await page.evaluate(async () => {
      const { openImportAccess, ISOLATED_IMPORT_DATABASE } = await import('/src/ui/import/access.ts');
      if (!openImportAccess().canWrite) throw new Error('只在隔离来源播种测试库存');
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { batchPlan, bottle, compound } = await import('/tests/storage/inventory-fixtures.ts');
      const repo = createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE);
      const names = [
        { preferredName: '合成精确样品', cas: '64-17-5' },
        { preferredName: 'Fixture-ZH', nameZh: '合成中文试剂' },
        { preferredName: '合成双语试剂', nameEn: 'Synthetic English Reagent' },
        { preferredName: '合成别名试剂', aliases: ['LP-04'] },
        { preferredName: '合成模糊名称样品' },
        { preferredName: '合成冲突名称样品', cas: '67-64-1' },
      ];
      const addCompounds = names.map((patch, index) => {
        const base = compound(`locator-c${index}`);
        return { ...base, ...patch, dataSources: [{ ...base.dataSources[0], fields: Object.keys(patch) }] };
      });
      const addItems = Array.from({ length: 8 }, (_, index) => {
        const base = bottle(`locator-exact-${index}`, addCompounds[0].compoundId, index < 4 ? '合成库位 A' : '合成库位 B');
        return { ...base, bottleNumber: `L-${index + 1}`, brand: '合成品牌', specification: '合成规格',
          dataSources: [{ ...base.dataSources[0], fields: [...base.dataSources[0].fields, 'bottleNumber', 'brand', 'specification'] }] };
      });
      for (const entry of addCompounds.slice(1)) addItems.push(bottle(`bottle-${entry.compoundId}`, entry.compoundId, '合成库位 C'));
      addItems.push({ ...bottle('locator-unlinked', null), originalImportName: '合成未关联瓶' });
      await repo.writeInventory({ expectedInventoryRevision: 0, addCompounds, addItems });
      const plan = batchPlan('locator-source', 1);
      await repo.writeInventory({ ...plan, addItems: [{ ...plan.addItems[0], location: null }] });

      const { state, addRow, updateRow } = await import('/src/ui/model.ts');
      const rows = [
        { name: '合成反应基准', cas: '６４ – １７ − ５', mw: 198, actualMassMg: 1000, eq: 1, purity: 100 },
        { name: '合成中文试剂', mw: 201, eq: 1.1, purity: null },
        { name: ' synthetic  english reagent ', mw: 101, eq: 1.5, purity: null, mode: 'mass' },
        { name: 'ＬＰ－０４' }, { name: '合成模糊名称' }, { name: '合成冲突名称', cas: '7732-18-5' },
        { name: '合成未关联瓶' }, { name: '合成化合物' }, { name: '合成未入库试剂' },
      ];
      rows.forEach((patch, index) => {
        const previous = state.rows[index];
        if (previous) updateRow(previous.id, patch);
        else addRow(patch);
      });
    });
    await page.locator('#auto-unit').uncheck();
    const snapshot = () => page.evaluate(async () => {
      const { state } = await import('/src/ui/model.ts');
      return structuredClone(state.rows);
    });
    const before = await snapshot();
    await query();
    assert.match(await status.innerText(), /共 9 行.*找到 7 行.*多候选 1.*未找到 2/);
    assert.deepEqual(await groups.locator('[data-match-status]').allTextContents(),
      ['精确匹配', '名称匹配', '名称匹配', '名称匹配', '可能匹配', '未找到', '名称匹配', '名称匹配', '未找到']);
    assert.match(await group(5).innerText(), /CAS 冲突.*已排除 1 瓶/);
    assert.match(await group(1).locator('[data-location-dose]').innerText(), /1\.1 eq.*1116\.67 毫克/);
    assert.match(await group(2).locator('[data-location-dose]').innerText(), /1\.5 eq.*765\.15 毫克/);
    assert.deepEqual(await snapshot(), before);
    await shot('batch-success');
    checks.push('CAS、中文名、英文名、别名、模糊、冲突、批量顺序、部分无匹配、计算及草稿字段保护');

    await filter.selectOption('multiple');
    assert.equal(await groups.count(), 1);
    assert.match(await group(0).innerText(), /候选 8 瓶 · 有多个可能位置/);
    assert.deepEqual(new Set(await group(0).locator('[data-recorded-location]').allTextContents()), new Set(['合成库位 A', '合成库位 B']));
    await shot('multiple-locations');
    await group(0).getByRole('button', { name: '下一组瓶' }).click();
    assert.equal(await group(0).locator('.locator-bottle').count(), 2);
    assert.match(await group(0).innerText(), /L-8/);
    await filter.selectOption('missing');
    assert.equal(await groups.count(), 2);
    assert.match(await group(8).innerText(), /未找到库存记录/);
    await shot('not-found');
    await filter.selectOption('all');
    await group(3).locator('summary').click();
    assert.match(await group(3).innerText(), /已知别名精确一致/);
    await group(6).locator('summary').click();
    assert.match(await group(6).innerText(), /库存瓶未关联化合物/);
    assert.match(await group(6).innerText(), /未记录位置/);
    assert.equal(await group(6).locator('[data-recorded-location]').count(), 0);
    await group(7).locator('summary').click();
    await group(7).getByText(/合成测试\.xlsx.*合成表.*第 5 行/).first().waitFor();
    assert.match(await group(7).innerText(), /未确认位置建议（工作表）：合成表/);
    assert.equal(await group(7).locator('[data-recorded-location]').count(), 0);
    assert.match(await group(7).innerText(), /第 2 列.*合成样品/);
    checks.push('所有候选瓶分页、多个位置、过滤、未关联瓶、缺失位置、Sheet 建议和真实来源读取');

    await group(8).getByRole('button', { name: '定位反应行' }).click();
    assert.equal(await input('r9').evaluate(element => element === document.activeElement), true);
    await input('r9').fill('合成未关联瓶');
    assert.match(await page.locator('#locator-top-status').innerText(), /结果已过期/);
    assert.match(await status.innerText(), /反应试剂已变更/);
    assert.equal(await groups.count(), 0);
    await page.evaluate(() => {
      const button = document.getElementById('btn-query-locations');
      const name = document.querySelector('tr[data-row="r9"] input[data-field="name"]');
      button.click();
      name.value = '合成未入库试剂';
      name.dispatchEvent(new InputEvent('input', { bubbles: true }));
      button.click();
    });
    await ready();
    assert.match(await group(8).innerText(), /合成未入库试剂.*未找到/s);
    await page.evaluate(() => {
      document.getElementById('btn-query-locations').click();
      document.querySelector('[data-locator-action="cancel"]').click();
    });
    assert.match(await status.innerText(), /已取消/);
    await action('query').click(); await ready();
    await page.locator('#reaction-name').fill('合成反应改名');
    assert.match(await page.locator('#locator-top-status').innerText(), /结果已过期/);
    await action('clear').click();
    assert.equal(await groups.count(), 0);
    assert.match(await status.innerText(), /一键检索本地库存位置/);
    checks.push('定位原行、身份修改失效、并发重查、取消与清除');

    await page.locator('#inventory-single-mode').click();
    await search.fill('合成关键词');
    await shot('sidebar-open');
    const width = (await table.boundingBox()).width;
    await toggle.click();
    assert.equal(await search.isVisible(), false);
    assert.ok((await table.boundingBox()).width > width + 100);
    await shot('sidebar-closed');
    await toggle.press('Enter');
    assert.equal(await search.inputValue(), '合成关键词');
    await toggle.click();
    await query();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
    await page.locator('#inventory-single-mode').click();
    assert.equal(await search.inputValue(), '合成关键词');
    checks.push('侧栏边界把手、键盘、释放宽度、保留搜索词、查询自动展开');

    await query();
    for (const [width, height] of [[1440, 900], [1280, 720], [1920, 1080], [911, 512], [820, 800], [760, 800]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      const handle = await toggle.boundingBox();
      const queryBox = await queryButton.boundingBox();
      assert.ok(handle && handle.width > 0 && handle.x >= 0 && handle.x + handle.width <= width + 1, `${width}px 收起按钮可见且在视口内`);
      assert.ok(queryBox && queryBox.x >= 0 && queryBox.x + queryBox.width <= width + 1, `${width}px 顶栏查询按钮可见`);
      if (width >= 1121) {
        const sheet = await page.locator('.sheetcard').boundingBox();
        const aside = await page.locator('#search-panel').boundingBox();
        assert.ok(aside && sheet.x + sheet.width <= aside.x + 1, `${width}px 侧栏应贴在工作区右侧`);
      }
      const controls = await page.locator('.topbar button, .topbar summary, .topbar input').evaluateAll(elements =>
        elements
          .filter(el => el.offsetParent !== null && !el.closest('details:not([open]) > :not(summary)'))
          .map(el => { const box = el.getBoundingClientRect(); return [box.left, box.right, box.top, box.bottom]; })
          .filter(([l, r, t, b]) => r - l > 0 && b - t > 0));
      for (const [index, [left, right, top, bottom]] of controls.entries()) {
        assert.ok(left >= -1 && right <= width + 1);
        assert.ok(controls.slice(index + 1).every(([l, r, t, b]) => right <= l + 1 || r <= left + 1 || bottom <= t + 1 || b <= top + 1));
      }
    }
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.locator('.topbar').screenshot({ path: `${out}/toolbar.png` });
    checks.push('三档验收分辨率和 1024 / 820 / 760px 窄屏，无控件重叠或横向溢出');

    await context.setOffline(true);
    await query();
    assert.match(await status.innerText(), /找到 7 行/);
    checks.push('已加载工作台断网后可重新读库查询');
    await context.setOffline(false);

    await page.evaluate(async () => {
      const { ISOLATED_IMPORT_DATABASE } = await import('/src/ui/import/access.ts');
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { bottle } = await import('/tests/storage/inventory-fixtures.ts');
      const repository = createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE);
      const addItems = Array.from({ length: 12000 }, (_, index) => ({
        ...bottle(`locator-performance-${index}`, null, '合成压力库位'), originalImportName: `合成性能样品 ${index}`,
      }));
      await repository.writeInventory({ expectedInventoryRevision: 2, addItems });
    });
    const coldMs = await query();
    const warmMs = [await query(), await query(), await query()];
    assert.match(await status.innerText(), /共 9 行.*找到 7 行/);
    await input('r9').fill('合成性能样品');
    await query();
    assert.match(await group(8).innerText(), /模糊范围过大/);
    assert.equal(await group(8).locator('.locator-bottle').count(), 6);

    await page.evaluate(async () => {
      const { addRow } = await import('/src/ui/model.ts');
      addRow({ name: '分页用合成试剂甲' });
      addRow({ name: '分页用合成试剂乙' });
    });
    await query();
    assert.match(await status.innerText(), /共 11 行/);
    assert.equal(await groups.count(), 10);
    await action('next').click();
    assert.equal(await groups.count(), 1);
    assert.match(await group(10).innerText(), /分页用合成试剂乙/);
    await action('previous').click();
    assert.equal(await groups.count(), 10);
    checks.push('万瓶库存修订缓存、模糊限额和十行一页的反应分页');
    assert.deepEqual(errors, []);
    assert.deepEqual(external, []);
    const report = JSON.stringify({ browser: await browser.version(), checks, inventoryBottles: 12015, coldMs, warmMs, errors, external }, null, 2);
    await fs.writeFile(`${out}/report.json`, report);
    console.log(report);
  } finally { await browser.close(); if (server) await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
