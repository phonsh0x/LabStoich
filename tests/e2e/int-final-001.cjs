const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
let playwright;
try { playwright = require('playwright'); }
catch { playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }

const providedUrl = process.argv[2];
const out = 'test-results/int-final-001';

(async () => {
  let server = null;
  let url = providedUrl;
  if (!url) {
    const vite = await import('vite');
    server = await vite.createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
    await server.listen();
    url = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  const browser = await playwright.chromium.launch({ channel: process.env.LABSTOICH_BROWSER_CHANNEL || 'chrome', headless: true });
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });
  const page = await context.newPage();
  const errors = [], externalRequests = [], checks = [];
  page.on('pageerror', error => errors.push(String(error)));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === new URL(url).origin) return route.continue();
    externalRequests.push(route.request().url());
    return route.abort();
  });

  const row = id => page.locator(`tr[data-row="${id}"]`);
  const cell = (id, col) => row(id).locator(`td[data-col="${col}"]`);
  const input = (id, field) => row(id).locator(`input[data-field="${field}"]`);
  const output = (id, col) => cell(id, col).locator('.q-value').innerText();
  const note = (id, col, status) => cell(id, col).locator(`[data-purity-assumption="${status}"]`);
  const detail = field => page.locator(`[data-detail="${field}"]`);
  const detailStatus = page.locator('[data-detail-status]');
  const detailReadout = label => page.locator('.readout-list > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
  const issues = (id, severity) => page.locator(`#issue-panel .issue--${severity} [data-issue-row="${id}"]`);
  const save = () => page.locator('#save-status[data-state="saved"]').waitFor();
  const milligrams = () => page.locator('#auto-unit').uncheck();

  async function checkAmounts() {
    assert.deepEqual(await Promise.all(['r1', 'r2', 'r3'].map(id => output(id, 'mmol'))), ['5.051', '5.556', '7.576']);
    assert.deepEqual(await Promise.all(['r2', 'r3'].map(id => output(id, 'dose'))), ['1116.67', '765.15']);
    for (const id of ['r2', 'r3']) {
      assert.equal(await cell(id, 'dose').locator('.q-unit').innerText(), '毫克');
      assert.equal(await note(id, 'dose', 'missing').innerText(), '按 100% 估算');
      assert.equal(await issues(id, 'warning').count(), 0);
      assert.equal(await issues(id, 'error').count(), 0);
    }
  }

  async function checkLayouts(count) {
    for (const [width, height] of [[1366, 768], [1920, 1080], [2560, 1440]]) {
      await page.setViewportSize({ width, height });
      assert.equal(await page.locator('.dose-table tbody tr[data-row]').count(), count);
      assert.equal(await page.locator('#search-panel').isVisible(), true);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
      for (const selector of ['.topbar', '.sheet-head', '.sheetcard', '#detail-panel', '#search-panel', '.statusbar']) {
        const box = await page.locator(selector).boundingBox();
        assert.ok(box && box.width > 0 && box.x >= -1 && box.x + box.width <= width + 1, `${count} 行 ${width}px ${selector}`);
      }
      const sheet = await page.locator('.sheetcard').boundingBox();
      const rail = await page.locator('#search-panel').boundingBox();
      assert.ok(sheet.x + sheet.width <= rail.x + 1, `${count} 行 ${width}px 工作区与侧栏重叠`);
      assert.ok(sheet.y + sheet.height <= height + 1, `${count} 行 ${width}px 投料表超出视口`);
      assert.ok(rail.y + rail.height <= height + 1, `${count} 行 ${width}px 侧栏超出视口`);
      const scrolls = await page.locator('#table-wrap').evaluate(element => element.scrollHeight > element.clientHeight + 1);
      assert.equal(scrolls, count === 20 && height <= 1080, `${count} 行 ${width}px 投料区滚动`);
    }
    checks.push(`${count} 行 × 1366 / 1920 / 2560`);
  }

  try {
    await fs.mkdir(out, { recursive: true });
    await page.goto(url);
    await page.locator('.dose-table').waitFor();
    await save();
    // 在当前活动草稿内写入该上下文专用的旧版纯度字段。
    await page.evaluate(async () => {
      const { state } = await import('/src/ui/model.ts');
      const { indexedDbStore } = await import('/src/storage/reaction-draft.ts');
      const rows = structuredClone(state.rows.slice(0, 3));
      Object.assign(rows[0], { mw: 198, actualMassMg: 1000, eq: 1, purity: 100 });
      Object.assign(rows[1], { mw: 201, eq: 1.1, purity: null, purityKind: 'unknown', rawInputs: {} });
      Object.assign(rows[2], { mw: 101, eq: 1.5, purity: null, mode: 'mass', density: null, rawInputs: {} });
      const store = indexedDbStore(indexedDB), current = await store.read();
      await store.write({ schemaVersion: 1, reactionId: current.reactionId, reactionName: '合成集成草稿',
        reagents: rows, baselineReagentId: rows[0].id, updatedAt: new Date().toISOString(), revision: current.revision + 1 });
    });
    await page.reload();
    await save();
    await milligrams();
    await checkAmounts();
    assert.equal(await page.locator('#issue-panel .issue--error').count(), 0);
    assert.equal(await page.locator('#summary-issues-value').innerText(), '数据完整');
    assert.equal(await page.locator('#btn-toggle-issues').getAttribute('data-severity'), 'ok');
    assert.equal(await row('r1').locator('[data-purity-assumption]').count(), 0);
    await checkLayouts(3);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.locator('#preset-select').selectOption('solution');
    assert.equal(await input('r2', 'purity').inputValue(), '');
    await cell('r2', 'dose').locator('.q-value').click();
    assert.equal(await cell('r2', 'dose').locator('input').count(), 0);
    assert.match(await page.locator('#message').innerText(), /计划投料量由 eq 与基准行推导/);
    assert.equal(await detailReadout('计划称量').innerText(), '1116.67 毫克');
    assert.match(await detailStatus.innerText(), /纯度未提供.*按 100% 估算/);
    checks.push('旧版空纯度草稿恢复、两行精确质量、表格详情和只读说明');

    await detail('purityKind').selectOption('hplc-area-percent');
    await detail('purity').fill('98');
    assert.equal(await input('r2', 'purity').inputValue(), '98');
    assert.equal(await output('r2', 'dose'), '1116.67');
    assert.match(await note('r2', 'dose', 'non-mass-indicator').getAttribute('title'), /不能作为质量纯度依据/);
    assert.match(await detailStatus.innerText(), /非质量纯度指标.*按 100% 估算/);
    assert.equal(await issues('r2', 'warning').count(), 1);
    assert.equal(await page.locator('#btn-toggle-issues').getAttribute('data-severity'), 'warn');
    await detail('purityKind').selectOption('mass-percent');
    await detail('purity').fill('95');
    assert.equal(await output('r2', 'dose'), '1175.44');
    assert.equal(await detailReadout('计划称量').innerText(), '1175.44 毫克');
    assert.equal(await row('r2').locator('[data-purity-assumption]').count(), 0);
    await detail('purity').fill('bad');
    assert.equal(await output('r2', 'dose'), '—');
    assert.equal(await input('r2', 'purity').inputValue(), 'bad');
    if (await page.locator('#issue-drawer').isHidden()) await page.locator('#btn-toggle-issues').click();
    await issues('r2', 'error').click();
    assert.equal(await row('r2').getAttribute('data-selected'), 'true');
    assert.equal(await input('r2', 'purity').evaluate(element => document.activeElement === element), true);
    if (await page.locator('#issue-drawer').isVisible()) await page.keyboard.press('Escape');
    await input('r2', 'purity').fill('');
    await row('r2').locator('[data-purity-kind]').selectOption('unknown');
    checks.push('HPLC、明确 95%、非法值、异常点击定位');

    await row('r3').locator('[data-action="toggle-mode"]').click();
    assert.equal(await output('r3', 'dose'), '—');
    if (await page.locator('#issue-drawer').isHidden()) await page.locator('#btn-toggle-issues').click();
    assert.match(await issues('r3', 'error').innerText(), /密度/);
    await page.keyboard.press('Escape');
    await input('r3', 'density').fill('0.8');
    assert.equal(await output('r3', 'dose'), '956.44');
    assert.equal(await note('r3', 'dose', 'missing').count(), 1);
    await input('r3', 'density').fill('');
    await row('r3').locator('[data-action="toggle-mode"]').click();
    checks.push('空纯度的体积模式仍严格要求密度');

    const actual = input('r1', 'actual');
    await actual.click();
    await actual.evaluate(element => element.setSelectionRange(1, 2));
    await actual.press('2');
    assert.deepEqual(await actual.evaluate(element => [element === document.activeElement, element.selectionStart]), [true, 2]);
    assert.equal(await detail('actualMassMg').inputValue(), '1200');
    assert.equal(await output('r2', 'dose'), '1340.00');
    assert.match(await page.locator('#summary-base-meta').innerText(), /6\.061 毫摩尔/);
    await detail('actualMassMg').fill('');
    assert.equal(await actual.inputValue(), '');
    await detail('actualMassMg').fill('1000.00');
    assert.equal(await actual.inputValue(), '1000.00');
    await input('r1', 'purity').fill('');
    assert.equal(await note('r1', 'mmol', 'missing').count(), 1);
    assert.equal(await output('r2', 'dose'), '1116.67');
    await input('r1', 'purity').fill('100');
    assert.equal(await note('r1', 'mmol', 'missing').count(), 0);
    checks.push('基准质量双向同步、原文、光标及显式 100%');

    const search = page.locator('#search-input');
    const toggle = page.locator('#btn-toggle-search');
    await page.locator('#inventory-single-mode').click();
    await search.fill('合成查找');
    const width = (await page.locator('#table-wrap').boundingBox()).width;
    await toggle.click();
    assert.equal(await search.isVisible(), false);
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    assert.ok((await page.locator('#table-wrap').boundingBox()).width > width + 100);
    await toggle.press('Enter');
    assert.equal(await search.inputValue(), '合成查找');
    await toggle.click();
    await save();
    await page.reload();
    await save();
    assert.equal(await actual.inputValue(), '1000.00');
    assert.equal(await search.isVisible(), false);
    assert.equal(await toggle.isVisible(), true);
    assert.equal(await toggle.getAttribute('aria-label'), '展开右侧检查器');
    await toggle.click();
    await page.locator('#inventory-single-mode').click();
    assert.equal(await search.isVisible(), true);
    assert.equal(await toggle.getAttribute('aria-label'), '收起右侧检查器');
    await page.locator('#inspector-tab-detail').click();
    await milligrams();
    await checkAmounts();
    checks.push('侧栏释放宽度、边界入口鼠标与键盘双向切换、关键词和折叠持久化及草稿刷新');

    await page.locator('#preset-select').selectOption('standard');
    await context.setOffline(true);
    await input('r2', 'eq').fill('1.2');
    assert.equal(await output('r2', 'dose'), '1218.18');
    await input('r2', 'eq').fill('1.1');
    await save();
    await checkAmounts();
    checks.push('已加载工作台断网计算和本地自动保存');
    for (let index = 3; index < 20; index++) await page.locator('#btn-add-row').click();
    await checkLayouts(20);
    assert.deepEqual(errors, []);
    assert.deepEqual(externalRequests, []);
    const report = JSON.stringify({ browser: await browser.version(), checks, errors, externalRequests }, null, 2);
    await fs.writeFile(`${out}/report.json`, report);
    console.log(report);
  } finally { await browser.close(); if (server) await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
