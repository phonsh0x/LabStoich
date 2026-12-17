/* Batch 1 定向端到端验证：丢锁常驻横幅+beforeunload / 纯度自动质量百分比+底栏降噪 / 名称联想+化合物库智能填充 / 点击计划投料格直达实际称量框。隔离随机端口，绝不触碰 4173。 */
const assert = require('node:assert/strict');
const { selectColumnPreset } = require('./workbench-controls.cjs');
const fs = require('node:fs');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

async function openToolbox(page, selector) {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) {
    await page.locator('#toolbox-menu > summary').click();
  }
  await page.locator(selector).click();
}

(async () => {
  const vite = await import('vite');
  const devServer = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await devServer.listen();
  const previewServer = await vite.preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });

  const prodUrl = 'http://127.0.0.1:' + previewServer.httpServer.address().port;
  const devUrl = 'http://127.0.0.1:' + devServer.httpServer.address().port;
  const checks = [];
  const errors = [];

  fs.mkdirSync('test-results/batch1', { recursive: true });
  const profile = fs.mkdtempSync(path.resolve('test-results/batch1/profile-'));
  let persistentCtx;
  let browser;

  try {
    // =========================================================================
    // 1. Task #4：丢锁态下 1440×900 与 < 880px (800×720) 横幅均可见 + 编辑后 beforeunload
    // =========================================================================
    persistentCtx = await playwright.chromium.launchPersistentContext(profile, {
      channel: 'chrome',
      headless: true,
      viewport: { width: 1440, height: 900 },
    });
    persistentCtx.on('page', p => p.on('pageerror', e => errors.push(String(e))));

    const tab1 = await persistentCtx.newPage();
    await tab1.goto(prodUrl, { waitUntil: 'networkidle' });
    await tab1.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
    assert.equal(await tab1.locator('#readonly-lock-banner').isVisible(), false, '持锁页不应显示丢锁横幅');

    const tab2 = await persistentCtx.newPage();
    await tab2.goto(prodUrl, { waitUntil: 'networkidle' });
    await tab2.waitForFunction(() => !document.querySelector('.app-shell')?.inert);

    for (const [width, height] of [[1440, 900], [800, 720]]) {
      await tab2.setViewportSize({ width, height });
      const banner = tab2.locator('#readonly-lock-banner');
      await banner.waitFor({ state: 'visible' });
      assert.match(await banner.innerText(), /另一个标签页正在编辑，本页修改不会保存/);
      const retryBtn = tab2.locator('#btn-readonly-retry');
      assert.equal(await retryBtn.isVisible(), true);
      const box = await banner.boundingBox();
      assert.ok(box && box.width > 0 && box.x >= -1 && box.x + box.width <= width + 1, `${width}px 横幅越界`);
      const overflow = await tab2.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 1, `${width}px 丢锁横幅导致横向溢出: ${overflow}`);
    }
    const saveTitle = await tab2.locator('#save-status').getAttribute('title');
    assert.match(saveTitle || '', /其他页面正在编辑/, '#save-status title 应展示完整丢锁原因');

    // 未编辑前 beforeunload 不拦截
    const cleanPrevented = await tab2.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    assert.equal(cleanPrevented, false, '未编辑的只读页不应触发 beforeunload');

    // 编辑后触发 beforeunload
    await tab2.locator('input[data-row="r1"][data-field="name"]').fill('只读页半小时录入');
    const dirtyPrevented = await tab2.evaluate(() => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    });
    assert.equal(dirtyPrevented, true, '只读页发生内存编辑后必须触发 beforeunload');

    let beforeUnloadFired = false;
    const beforeUnloadDialog = tab2.waitForEvent('dialog').then(async (dialog) => {
      if (dialog.type() === 'beforeunload') beforeUnloadFired = true;
      await dialog.accept();
    });
    await tab2.close({ runBeforeUnload: true });
    await beforeUnloadDialog;
    assert.equal(beforeUnloadFired, true, '关闭已编辑的只读页应弹出 beforeunload 提醒');
    await persistentCtx.close();
    persistentCtx = null;
    checks.push('Task #4: lock-loss banner visible at 1440x900 & 800x720 + save-status title + beforeunload guard');

    // =========================================================================
    // 2. Task #1 + Task #3 + Task #10（在生产预览构建上校验首屏懒加载 + 交互）
    // =========================================================================
    browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
    const prodCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const prodRequests = [];
    const unexpectedDialogs = [];
    await prodCtx.route('**/*', route => {
      const reqUrl = route.request().url();
      if (!/^https?:/.test(reqUrl) || new URL(reqUrl).origin === prodUrl) {
        prodRequests.push(new URL(reqUrl).pathname);
        return route.continue();
      }
      return route.abort();
    });
    const page = await prodCtx.newPage();
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('dialog', async d => {
      unexpectedDialogs.push(`${d.type()}:${d.message()}`);
      await d.dismiss();
    });

    await page.goto(prodUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !document.querySelector('.app-shell')?.inert);

    // 确认首屏零加载 library-*.js
    assert.deepEqual(prodRequests.filter(p => /\/assets\/library-.*\.js$/i.test(p)), [], '首屏严禁加载 library-*.js');

    // --- Task #1：主表新建行输入纯度 98 自动切为质量百分比 + 正常 5 行底栏绿灯 ---
    await selectColumnPreset(page, 'solution');
    await page.locator('#btn-add-row').click();
    const newRow = page.locator('tbody tr[data-row]').last();
    const newRowId = await newRow.getAttribute('data-row');
    assert.equal(await newRow.locator('[data-purity-kind]').inputValue(), 'unknown');
    await newRow.locator('input[data-field="mw"]').fill('100');
    await newRow.locator('input[data-field="eq"]').fill('1');
    await newRow.locator('input[data-field="purity"]').fill('98');
    assert.equal(await newRow.locator('[data-purity-kind]').inputValue(), 'mass-percent', '主表输入有效纯度应自动设为 mass-percent');
    const newDoseVal = (await newRow.locator('td[data-col="dose"] .q-value').innerText()).trim();
    assert.ok(newDoseVal !== '—' && Number(newDoseVal) > 0, `自动设质量百分比后应正常出数，实测 ${newDoseVal}`);

    // 右侧详情纯度框输入有效数字同样自动设 mass-percent
    await page.locator('#btn-add-row').click();
    const detailRow = page.locator('tbody tr[data-row]').last();
    const detailRowId = await detailRow.getAttribute('data-row');
    await detailRow.locator('input[data-field="name"]').click();
    await page.locator('#detail-panel input[data-detail="purity"]').fill('95');
    assert.equal(await page.locator('#detail-panel select[data-detail="purityKind"]').inputValue(), 'mass-percent');
    assert.equal(await detailRow.locator('[data-purity-kind]').inputValue(), 'mass-percent');

    // 构造 5 行正常反应（含空纯度行 + 手填密度液体行）确认底栏绿灯
    await page.locator(`[data-action="delete-row"][data-row="${detailRowId}"]`).click();
    await page.locator(`[data-action="delete-row"][data-row="${newRowId}"]`).click();
    await page.locator('input[data-row="r4"][data-field="mw"]').fill('150'); // r4 空白纯度
    await page.locator('input[data-row="r5"][data-field="density"]').fill('0.85'); // r5 手填密度
    await page.locator('input[data-row="r2"][data-field="purity"]').fill('');
    await page.locator('[data-purity-kind="r2"]').selectOption('unknown');
    assert.equal(await page.locator('#btn-toggle-issues').getAttribute('data-severity'), 'ok', '正常 5 行反应（含空纯度与手填密度）底栏应绿灯');
    assert.equal(await page.locator('#summary-issues-value').innerText(), '数据完整');
    // 非质量纯度指标仍亮黄灯
    await page.locator('[data-purity-kind="r2"]').selectOption('hplc-area-percent');
    await page.locator('input[data-row="r2"][data-field="purity"]').fill('97');
    assert.equal(await page.locator('#btn-toggle-issues').getAttribute('data-severity'), 'warn', '非质量纯度指标应亮黄灯');
    await page.locator('[data-purity-kind="r2"]').selectOption('mass-percent');
    assert.equal(await page.locator('#btn-toggle-issues').getAttribute('data-severity'), 'ok');
    checks.push('Task #1: table & detail purity auto mass-percent + clean green issue bar for routine rows');

    // --- Task #3：主表名称框 Et3N / 三乙胺 联想直填（含密度、不劫持 Enter） + 化合物库智能填充 ---
    await page.locator('#btn-add-row').click();
    const predictRow = page.locator('tbody tr[data-row]').last();
    const predictRowId = await predictRow.getAttribute('data-row');
    const nameInput = predictRow.locator('input[data-field="name"]');
    await nameInput.click();
    await nameInput.type('Et3N');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });
    assert.ok(prodRequests.some(p => /\/assets\/library-.*\.js$/i.test(p)), '名称框输入后应按需懒加载 library-*.js');
    const popMeta = await page.evaluate(() => {
      const pop = document.getElementById('mw-predict-popover');
      return {
        parent: pop?.parentElement?.tagName,
        pos: pop ? getComputedStyle(pop).position : '',
        activeCount: pop ? pop.querySelectorAll('[aria-selected="true"]').length : -1,
        firstName: pop?.querySelector('.mw-predict-name')?.textContent?.trim(),
      };
    });
    assert.equal(popMeta.parent, 'BODY');
    assert.equal(popMeta.pos, 'fixed');
    assert.equal(popMeta.activeCount, 0);
    assert.equal(popMeta.firstName, '三乙胺');
    await page.locator('#mw-predict-popover .mw-predict-item').first().click();
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });
    assert.equal(await page.locator(`input[data-row="${predictRowId}"][data-field="name"]`).inputValue(), '三乙胺');
    assert.equal(Number(await page.locator(`input[data-row="${predictRowId}"][data-field="mw"]`).inputValue()), 101.19);
    const filledDensity = Number(await page.locator(`input[data-row="${predictRowId}"][data-field="density"]`).inputValue());
    assert.ok(filledDensity > 0.7 && filledDensity < 0.8, `名称联想选填三乙胺应带出参考密度，实测 ${filledDensity}`);

    // 手输「三乙胺」直接按 Enter 绝不被劫持，且跳至下一行
    const r2Name = page.locator('input[data-row="r2"][data-field="name"]');
    await r2Name.click();
    await r2Name.fill('');
    await r2Name.type('三乙胺');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });
    await page.keyboard.press('Enter');
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });
    assert.equal(await r2Name.inputValue(), '三乙胺');
    const focusedAfterEnter = await page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLInputElement ? `${el.dataset.field}:${el.dataset.row}` : '';
    });
    assert.equal(focusedAfterEnter, 'name:r3', `名称框未选候选按 Enter 应保持跳到下一行，实测 ${focusedAfterEnter}`);

    // 化合物库弹窗：选中非空行 r1 -> 乙醇默认勾选参考密度 -> 点击加入自动新增一行，零 window.confirm
    await page.locator('input[data-row="r1"][data-field="name"]').click();
    const r1NameBefore = await page.locator('input[data-row="r1"][data-field="name"]').inputValue();
    const countBeforeCatalog = await page.locator('tbody tr[data-row]').count();
    await openToolbox(page, '#btn-compound-library');
    await page.locator('#catalog-query').fill('64-17-5');
    await page.locator('#catalog-results button[data-compound-id="pubchem:702"]').click();
    assert.equal(await page.locator('#catalog-density').isChecked(), true, '存在参考密度且无冲突时应默认勾选');
    await page.locator('[data-catalog="fill"]').click();
    await page.locator('#compound-library').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('input[data-row="r1"][data-field="name"]').inputValue(), r1NameBefore, '非空行不得被覆盖');
    assert.equal(await page.locator('tbody tr[data-row]').count(), countBeforeCatalog + 1, '非空行点击加入应新增一行');
    const addedEthanol = page.locator('tbody tr[data-row]').last();
    assert.equal(await addedEthanol.locator('input[data-field="name"]').inputValue(), '乙醇');
    assert.ok(Number(await addedEthanol.locator('input[data-field="density"]').inputValue()) > 0.78);

    // 化合物库弹窗：选中空行 -> 点击加入直接填入当前空行，不新增多余行
    await page.locator('#btn-add-row').click();
    const emptyRow = page.locator('tbody tr[data-row]').last();
    const emptyRowId = await emptyRow.getAttribute('data-row');
    const countWithEmpty = await page.locator('tbody tr[data-row]').count();
    await emptyRow.locator('input[data-field="name"]').click();
    await openToolbox(page, '#btn-compound-library');
    await page.locator('#catalog-query').fill('121-44-8');
    await page.locator('#catalog-results button[data-compound-id="pubchem:8471"]').click();
    await page.locator('[data-catalog="fill"]').click();
    await page.locator('#compound-library').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('tbody tr[data-row]').count(), countWithEmpty, '空行点击加入应原地填入而非新增行');
    assert.equal(await page.locator(`input[data-row="${emptyRowId}"][data-field="name"]`).inputValue(), '三乙胺');
    assert.deepEqual(unexpectedDialogs, [], `常规填充不应弹出任何 window.confirm，实测 ${JSON.stringify(unexpectedDialogs)}`);
    checks.push('Task #3: name predict (Et3N/三乙胺 + density + Enter safe) + compound library smart fill & default density & zero confirm');

    // --- Task #10：点击非基准行计划投料格自动展开右侧详情并聚焦实际称量/体积框 ---
    // 先把右侧检查器切到「库存检索」并收起，验证点击非基准行 dose 格能自动展开并切回「试剂详情」聚焦
    await page.locator('#inventory-single-mode').click();
    await page.locator('#btn-toggle-search').click();
    assert.equal(await page.locator('#search-panel').isVisible(), false);

    await page.locator('tr[data-row="r2"] td[data-col="dose"]').click();
    assert.equal(await page.locator('#search-panel').isVisible(), true, '点击非基准行投料格应自动展开右侧检查器');
    assert.equal(await page.locator('#detail-panel').isVisible(), true, '应自动切到试剂详情页签');
    assert.equal(await page.locator('tr[data-row="r2"]').getAttribute('data-selected'), 'true');
    const msgMass = await page.locator('#message').innerText();
    assert.doesNotMatch(msgMass, /正式计算接口|暂不提供/);
    assert.match(msgMass, /实际称量/);
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-detail')),
      'actualMassMg',
      '质量行点击投料格应聚焦 actualMassMg',
    );

    // 体积行 r3 点击投料格应聚焦 actualVolumeUL
    await page.locator('tr[data-row="r3"] td[data-col="dose"]').click();
    assert.equal(await page.locator('tr[data-row="r3"]').getAttribute('data-selected'), 'true');
    assert.equal(
      await page.evaluate(() => document.activeElement?.getAttribute('data-detail')),
      'actualVolumeUL',
      '体积行点击投料格应聚焦 actualVolumeUL',
    );
    checks.push('Task #10: clicking non-baseline dose cell opens inspector detail & focuses actualMassMg / actualVolumeUL');
    await prodCtx.close();

    // --- Task #1 补充：库存单瓶表单输入纯度自动设质量百分比（dev 隔离写入模式） ---
    const devCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const devPage = await devCtx.newPage();
    devPage.on('pageerror', e => errors.push(String(e)));
    await devPage.goto(devUrl);
    await devPage.waitForFunction(() => !document.querySelector('.app-shell')?.inert);
    await openToolbox(devPage, '#btn-manage-inventory');
    await devPage.locator('#manage-status').filter({ hasText: /已读取/ }).waitFor();
    await devPage.locator('[data-manage="add"]').click();
    assert.equal(await devPage.locator('#manage-form [name="purityKind"]').inputValue(), '');
    await devPage.locator('#manage-form [name="purity"]').fill('98.5');
    assert.equal(
      await devPage.locator('#manage-form [name="purityKind"]').inputValue(),
      'mass-percent',
      '库存单瓶表单输入有效纯度应自动设为 mass-percent',
    );
    await devCtx.close();
    checks.push('Task #1 (inventory form): bottle purity input auto-sets mass-percent');

    assert.deepEqual(errors, [], `不应有页面错误: ${errors.join('; ')}`);
    console.log(JSON.stringify({ status: 'PASS', checks, errors }, null, 2));
  } finally {
    await persistentCtx?.close();
    await browser?.close();
    await new Promise(resolve => previewServer.httpServer.close(resolve));
    await devServer.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
