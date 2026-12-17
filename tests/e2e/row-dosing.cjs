// 构建后在随机端口验证生产界面，仅使用临时浏览器上下文和虚构试剂。
const assert = require('node:assert/strict');
const path = require('node:path');
const { selectColumnPreset, selectDose } = require('./workbench-controls.cjs');
let pw;
try { pw = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }

const focused = async el => assert.equal(await el.evaluate(node => node === document.activeElement), true, String(el));
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

async function checkLayout(page) {
  assert.equal(await page.locator('#preset-select, .sheet-head select').count(), 0);
  assert.equal(await page.locator('th[data-col="mode"]').count(), 0);
  for (const [width, height] of [[911, 512], [1280, 720], [1440, 900]]) {
    await page.setViewportSize({ width, height });
    await frame(page);
    const problems = await page.evaluate(() => {
      const errors = [];
      const wrap = document.querySelector('#table-wrap');
      if (document.documentElement.scrollWidth > innerWidth || wrap.scrollWidth > wrap.clientWidth + 1) errors.push('横向溢出');
      const actual = wrap.querySelector('[data-field="actual"]');
      if (actual.scrollWidth > actual.clientWidth + 1) errors.push('实际值裁切');
      for (const row of wrap.querySelectorAll('tr[data-row]')) {
        const triggers = row.querySelectorAll('[data-action="dose-mode"]');
        if (triggers.length !== 1) errors.push(row.dataset.row);
        const rect = triggers[0].getBoundingClientRect();
        const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
        if (!triggers[0].contains(hit)) errors.push('遮挡 ' + row.dataset.row);
        for (const other of row.querySelectorAll('.dose-edit,.td--dose .qty-primary,.baseline-choose,.row-delete')) {
          const b = other.getBoundingClientRect();
          if (b.right > rect.left && b.left < rect.right && b.top < rect.bottom && b.bottom > rect.top) errors.push('重叠 ' + other.className);
        }
      }
      return errors;
    });
    assert.deepEqual(problems, [], width + 'px');
    const trigger = page.locator('tr[data-row="r5"] [data-action="dose-mode"]');
    await trigger.click();
    const menu = page.locator('body > #dose-menu');
    assert.ok(await menu.evaluate(el => {
      const r = el.getBoundingClientRect();
      return getComputedStyle(el).position === 'fixed' && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight;
    }));
    assert.deepEqual(await menu.locator('button').allTextContents(), ['固体称重（质量）', '液体量取（体积）', '商品溶液']);
    await page.keyboard.press('Escape');
    await focused(trigger);
    assert.equal(await trigger.getAttribute('aria-expanded'), 'false');
    if (width === 911) {
      await selectDose(page, 'r5', 'volume');
      const density = page.locator('[data-detail=density]');
      await focused(density);
      assert.ok(await density.evaluate(el => {
        const r = el.getBoundingClientRect();
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === el;
      }));
      await page.keyboard.press('Escape');
    }
    await page.locator('#btn-theme-toggle').click();
  }
}

async function checkMixed(page) {
  const row = n => page.locator(`tr[data-row="r${n}"]`);
  const field = (n, id) => row(n).locator(`input[data-field="${id}"]`);
  const dose = n => row(n).locator('td[data-col="dose"]');
  const trigger = n => row(n).locator('[data-action="dose-mode"]');
  const detail = id => page.locator(`[data-detail="${id}"]`);
  const mode = id => page.locator(`[data-detail-mode="${id}"]`);
  const amount = n => dose(n).locator('.q').textContent();
  const labels = () => Promise.all([1, 2, 3].map(n => trigger(n).textContent()));
  const solids = async () => {
    assert.equal(await field(1, 'actual').inputValue(), '100.00');
    assert.equal(await dose(1).locator('.cell-unit').innerText(), '毫克');
    assert.equal(await amount(2), '180.00毫克');
  };
  await field(1, 'eq').press('Tab');
  await focused(field(1, 'mw'));
  await page.keyboard.press('Enter');
  await focused(field(2, 'mw'));
  await page.keyboard.press('Shift+Enter');
  await focused(field(1, 'mw'));
  await page.keyboard.press('Tab');
  await focused(field(1, 'actual'));

  await field(1, 'mw').fill('100');
  await field(1, 'actual').fill('100.00');
  await field(2, 'mw').fill('120');
  await field(2, 'eq').fill('1.5');
  await selectDose(page, 'r3', 'mass');
  await field(3, 'name').fill('模拟液体 C');
  await field(3, 'mw').fill('100');
  await field(3, 'eq').fill('2');
  await detail('density').fill('');
  assert.deepEqual(await labels(), ['称重', '称重', '称重']);
  assert.equal(await amount(3), '200.00毫克');
  await solids();
  await page.locator('#inventory-single-mode').click();
  const sidebar = page.locator('#btn-toggle-search');
  await sidebar.click();
  await trigger(3).click();
  assert.equal(await sidebar.getAttribute('aria-expanded'), 'false');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await focused(detail('density'));
  assert.match(await page.locator('#message').innerText(), /试剂详情.*密度/);
  assert.equal(await row(3).getAttribute('data-selected'), 'true');
  assert.equal(await mode('volume').getAttribute('aria-pressed'), 'true');
  assert.equal(await amount(3), '—');
  await detail('density').fill('0.800');
  assert.equal(await amount(3), '250.00微升');
  assert.deepEqual(await labels(), ['称重', '称重', '液体']);
  await solids();

  await selectColumnPreset(page, 'liquid');
  await mode('mass').click();
  assert.equal(await trigger(3).textContent(), '称重');
  await field(3, 'density').fill('');
  await selectDose(page, 'r3', 'volume');
  await focused(field(3, 'density'));
  await field(3, 'density').fill('0.8');
  assert.equal(await detail('density').inputValue(), '0.8');
  assert.equal(await amount(3), '250.00微升');
  await selectColumnPreset(page, 'solution');
  // 表格先滚动再打开菜单，稍后到达的 scroll 事件不能关掉刚打开的菜单。
  const wrap = page.locator('#table-wrap');
  await trigger(3).evaluate(button => {
    const table = button.closest('#table-wrap');
    table.scrollLeft = table.scrollWidth;
    button.click();
  });
  await frame(page);
  assert.ok(await wrap.evaluate(table => table.scrollLeft > 0));
  assert.equal(await trigger(3).getAttribute('aria-expanded'), 'true');
  assert.ok(await page.locator('body > #dose-menu').isVisible());
  await wrap.evaluate(table => { table.scrollLeft = 0; });
  await frame(page);
  assert.equal(await page.locator('#dose-menu').count(), 0);
  assert.equal(await trigger(3).getAttribute('aria-expanded'), 'false');
  assert.ok(await row(3).locator('td[data-col="purity"]').evaluate(cell => {
    const bounds = cell.getBoundingClientRect();
    return [...cell.querySelectorAll('input,select')].every(el => {
      const box = el.getBoundingClientRect();
      return box.left >= bounds.left && box.right <= bounds.right;
    });
  }));
  const height = async () => (await row(3).boundingBox()).height;
  const comfortable = await height();
  await page.locator('#btn-density-toggle').click();
  const compact = await height();
  assert.ok(compact < comfortable && compact <= 44, `纯度列行高异常 ${comfortable} → ${compact}`);
  await page.locator('#btn-density-toggle').click();
  await selectColumnPreset(page, 'standard');
  await selectDose(page, 'r1', 'volume');
  await focused(detail('density'));
  await detail('density').fill('0.8');
  assert.equal(await dose(1).locator('.cell-unit').innerText(), '微升');
  assert.equal(await field(1, 'actual').inputValue(), '');
  await field(1, 'actual').fill('125.00');
  assert.equal(await detail('actualVolumeUL').inputValue(), '125.00');
  assert.equal(await amount(2), '180.00毫克');
  await mode('mass').click();
  await solids();

  await selectDose(page, 'r3', 'solution');
  const dialog = page.getByRole('dialog', { name: '商品溶液投料 · 模拟液体 C' });
  await dialog.locator('[name=concentration]').fill('2');
  await dialog.locator('[name=density]').fill('1.2');
  await dialog.locator('[name=target]').fill('1');
  await dialog.getByRole('button', { name: '应用到当前行' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await labels(), ['称重', '称重', '溶液']);
  assert.equal(await field(3, 'eq').inputValue(), '1');
  assert.equal(await amount(3), '500.00微升');
  assert.match(await page.locator('[data-detail-action=solution]').innerText(), /2 mol\/L/);
  await solids();
  // 总质量必须按瓶签 1.2 g/mL 换算，不能套用纯试剂的 0.8 g/mL。
  await selectDose(page, 'r3', 'mass');
  assert.equal(await amount(3), '600.00毫克');
  assert.equal(await mode('mass').getAttribute('aria-pressed'), 'true');
  await mode('volume').click();
  assert.equal(await trigger(3).textContent(), '溶液');
  assert.equal(await amount(3), '500.00微升');
  await page.locator('[data-detail-action=solution]').click();
  await dialog.getByRole('button', { name: '移除商品溶液规格' }).click();
  assert.equal(await trigger(3).textContent(), '液体');
  assert.equal(await amount(3), '125.00微升');
  await page.locator('#btn-columns').press('Enter');
  await focused(page.locator('[data-preset=standard]'));
  assert.deepEqual(await page.locator('#column-panel [data-preset]').allTextContents(), ['精简列', '显示密度', '显示密度和纯度', '自定义']);
  await page.locator('[data-preset=custom]').press('Enter');
  await focused(page.locator('[data-column=name]'));
  await page.locator('[data-column=dose]').uncheck();
  assert.equal(await page.locator('[data-preset=custom]').getAttribute('aria-pressed'), 'true');
  await page.keyboard.press('Escape');
  await focused(page.locator('#btn-columns'));
  await selectDose(page, 'r3', 'mass');
  await selectColumnPreset(page, 'standard');
  assert.equal(await amount(3), '100.00毫克');
  await solids();
}

(async () => {
  const { preview } = await import('vite');
  const server = await preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  try {
    const port = server.httpServer.address().port;
    assert.notEqual(port, 4173);
    const origin = 'http://127.0.0.1:' + port;
    for (const channel of ['chrome', 'msedge']) {
      const browser = await pw.chromium.launch({ channel, headless: true });
      try {
        const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1.25 });
        const errors = [], requests = [];
        page.setDefaultTimeout(10000);
        page.on('pageerror', e => errors.push(e.message));
        await page.route('**/*', route => {
          const url = new URL(route.request().url());
          if (url.origin !== origin) { errors.push(url.origin); return route.abort(); }
          requests.push(url.pathname);
          return route.continue();
        });
        await page.goto(origin);
        await page.locator('#save-status[data-state=saved]').waitFor();
        await checkLayout(page);
        assert.equal(requests.some(p => p.includes('commercial-solution-dialog')), false);
        await checkMixed(page);
        assert.ok(requests.some(p => p.includes('commercial-solution-dialog')));
        assert.deepEqual(errors, []);
        console.log(channel, port, 'PASS', '100.00 mg + 180.00 mg + 250.00 µL → 500.00 µL');
      } finally { await browser.close(); }
    }
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
