/* 分子量前缀实时预测 E2E 验证：隔离随机端口（绝不触碰 4173），验证首屏零加载大库、主表/详情双入口 2->25 递进筛选、点击回填计算、Enter 不劫持与键盘导航。 */
const assert = require('node:assert/strict');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

async function readPopoverState(page) {
  return page.evaluate(() => {
    const pop = document.getElementById('mw-predict-popover');
    if (!pop || pop.hidden) return { visible: false, count: 0, total: 0, mws: [], activeCount: 0, foot: '', rect: null };
    const items = [...pop.querySelectorAll('.mw-predict-item')];
    const foot = pop.querySelector('.mw-predict-foot')?.textContent?.trim() ?? '';
    const m = /共\s*(\d+)\s*项匹配/.exec(foot);
    const box = pop.getBoundingClientRect();
    return {
      visible: true,
      parentTag: pop.parentElement?.tagName ?? '',
      position: getComputedStyle(pop).position,
      count: items.length,
      total: m ? Number(m[1]) : 0,
      mws: items.map((el) => el.querySelector('.mw-predict-mw')?.textContent?.trim() ?? ''),
      names: items.map((el) => el.querySelector('.mw-predict-name')?.textContent?.trim() ?? ''),
      activeCount: items.filter((el) => el.getAttribute('aria-selected') === 'true').length,
      foot,
      rect: { left: box.left, right: box.right, top: box.top, bottom: box.bottom, vw: innerWidth, vh: innerHeight },
    };
  });
}

(async () => {
  const vite = await import('vite');
  const previewServer = await vite.preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  const prodUrl = 'http://127.0.0.1:' + previewServer.httpServer.address().port;
  const browser = await playwright.chromium.launch({
    channel: process.env.LABSTOICH_BROWSER_CHANNEL || 'chrome',
    headless: true,
  });

  const checks = [];
  const errors = [];
  const requests = [];

  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.route('**/*', (route) => {
      const reqUrl = route.request().url();
      if (!/^https?:/.test(reqUrl) || new URL(reqUrl).origin === prodUrl) {
        requests.push(new URL(reqUrl).pathname);
        return route.continue();
      }
      return route.abort();
    });

    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(prodUrl, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => !document.querySelector('.app-shell')?.inert);

    // 1. 首屏零加载 library-*.js
    const initialLibraryReqs = requests.filter((p) => /\/assets\/library-.*\.js$/i.test(p));
    assert.deepEqual(initialLibraryReqs, [], `首屏不应加载化合物大库: ${initialLibraryReqs.join(', ')}`);
    checks.push('initial load zero library chunk');

    // 先给基准行 r1 设好完整参数以便观察 r2 回填后自动计算
    const r1Mw = page.locator('input[data-row="r1"][data-field="mw"]');
    const r1Eq = page.locator('input[data-row="r1"][data-field="eq"]');
    const r1Actual = page.locator('input[data-row="r1"][data-field="actual"]');
    await r1Mw.fill('100');
    await r1Eq.fill('1');
    await r1Actual.fill('100'); // 1.000 mmol 基准

    // 2. 主台账 MW 框：输入 "2" -> 实时列出 2xx -> 输入 "5" -> 缩窄为 25x -> 点击候选回填并触发计算
    const r2Mw = page.locator('input[data-row="r2"][data-field="mw"]');
    const r2Eq = page.locator('input[data-row="r2"][data-field="eq"]');
    await r2Eq.fill('1');
    await r2Mw.click();
    await r2Mw.fill('');
    await r2Mw.type('2');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });

    const loadedLibraryReqs = requests.filter((p) => /\/assets\/library-.*\.js$/i.test(p));
    assert.ok(loadedLibraryReqs.length >= 1, '输入 MW 后应按需懒加载 library-*.js');

    const state2 = await readPopoverState(page);
    assert.equal(state2.visible, true);
    assert.equal(state2.parentTag, 'BODY');
    assert.equal(state2.position, 'fixed');
    assert.equal(state2.activeCount, 0, '默认不选中任何候选 (activeIndex = -1)');
    assert.ok(state2.count > 0 && state2.count <= 10);
    assert.ok(state2.total > state2.count);
    assert.ok(state2.mws.every((mw) => mw.startsWith('2')), `输入 2 候选均应以 2 开头: ${JSON.stringify(state2.mws)}`);
    assert.match(state2.foot, /共 \d+ 项匹配，继续输入缩小范围/);
    checks.push(`table prefix "2": ${state2.total} matches, rendered ${state2.count}`);

    await r2Mw.type('5');
    await page.waitForFunction(() => {
      const items = [...document.querySelectorAll('#mw-predict-popover .mw-predict-mw')];
      return items.length > 0 && items.every((el) => (el.textContent || '').trim().startsWith('25'));
    });

    const state25 = await readPopoverState(page);
    assert.equal(state25.visible, true);
    assert.equal(state25.activeCount, 0);
    assert.ok(state25.total > 0 && state25.total < state2.total, `输入 25 应缩窄匹配数: ${state25.total} < ${state2.total}`);
    assert.ok(state25.mws.every((mw) => mw.startsWith('25')), `输入 25 候选均应以 25 开头: ${JSON.stringify(state25.mws)}`);
    const pickedName = state25.names[0];
    const pickedMwNum = Number(state25.mws[0]);
    checks.push(`table prefix "25": narrowed ${state2.total} -> ${state25.total}`);

    await page.locator('#mw-predict-popover .mw-predict-item').first().click();
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });

    assert.equal(await page.locator('input[data-row="r2"][data-field="name"]').inputValue(), pickedName);
    assert.equal(Number(await page.locator('input[data-row="r2"][data-field="mw"]').inputValue()), pickedMwNum);
    const r2DoseVal = (await page.locator('tr[data-row="r2"] td[data-col="dose"] .q-value').innerText()).trim();
    assert.ok(r2DoseVal !== '—' && Number(r2DoseVal) > 0, `回填后应自动触发计算，实测 dose=${r2DoseVal}`);
    assert.ok(await page.locator('#detail-panel .insp-disclosure').isVisible(), '应写入化合物来源 compoundReference');
    checks.push(`table click-fill "${pickedName}" (MW ${pickedMwNum}) -> dose ${r2DoseVal}`);

    // 3. 右侧「试剂详情」MW 框：2 -> 25 递进筛选、视口内不越界、点击回填并同步主表计算
    await page.locator('tr[data-row="r3"] input[data-field="eq"]').fill('1');
    await page.locator('tr[data-row="r3"] input[data-field="name"]').click();
    const detailMw = page.locator('#detail-panel input[data-detail="mw"]');
    await detailMw.waitFor({ state: 'visible' });
    await detailMw.click();
    await detailMw.fill('');
    await detailMw.type('2');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });
    const det2 = await readPopoverState(page);
    assert.equal(det2.visible, true);
    assert.ok(det2.rect.left >= 0 && det2.rect.right <= det2.rect.vw + 1, `详情浮层不应溢出右边界: ${JSON.stringify(det2.rect)}`);
    assert.ok(det2.mws.every((mw) => mw.startsWith('2')));

    await detailMw.type('5');
    await page.waitForFunction(() => {
      const items = [...document.querySelectorAll('#mw-predict-popover .mw-predict-mw')];
      return items.length > 0 && items.every((el) => (el.textContent || '').trim().startsWith('25'));
    });
    const det25 = await readPopoverState(page);
    assert.ok(det25.total > 0 && det25.total < det2.total);
    const detPickedName = det25.names[1] ?? det25.names[0];
    const detPickedMwNum = Number(det25.mws[1] ?? det25.mws[0]);
    const pickIdx = det25.names[1] ? 1 : 0;

    await page.locator('#mw-predict-popover .mw-predict-item').nth(pickIdx).click();
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('input[data-row="r3"][data-field="name"]').inputValue(), detPickedName);
    assert.equal(Number(await page.locator('input[data-row="r3"][data-field="mw"]').inputValue()), detPickedMwNum);
    const r3DoseVal = (await page.locator('tr[data-row="r3"] td[data-col="dose"] .q-value').innerText()).trim();
    assert.ok(r3DoseVal !== '—' && Number(r3DoseVal) > 0, `详情回填后主表应实时计算，实测 dose=${r3DoseVal}`);
    checks.push(`detail prefix 2->25 click-fill "${detPickedName}" (MW ${detPickedMwNum}) -> dose ${r3DoseVal}`);

    // 4. 手输数字直接按 Enter 不被劫持（保持手输值 250，浮层关闭，并保持原表格 Enter 跳至下一行同列）
    await r2Mw.click();
    await r2Mw.fill('');
    await r2Mw.type('250');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });
    await page.keyboard.press('Enter');
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });
    assert.equal(await r2Mw.inputValue(), '250', '直接按 Enter 必须保留手输值 250，不被候选劫持');
    const activeAfterEnter = await page.evaluate(() => {
      const el = document.activeElement;
      return el instanceof HTMLInputElement ? `${el.dataset.field}:${el.dataset.row}` : '';
    });
    assert.equal(activeAfterEnter, 'mw:r3', `Enter 应维持原表格跳至下一行同列，实测 ${activeAfterEnter}`);
    checks.push('manual input + Enter not hijacked and jumps to next row');

    // 5. ArrowDown 显式选中后按 Enter 回填，以及 Esc 仅关闭浮层
    await r2Mw.click();
    await r2Mw.fill('');
    await r2Mw.type('25');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });
    await page.keyboard.press('Escape');
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });
    assert.equal(await r2Mw.inputValue(), '25');

    await r2Mw.type('6');
    await page.locator('#mw-predict-popover .mw-predict-item').first().waitFor({ state: 'visible' });
    const kbState = await readPopoverState(page);
    await page.keyboard.press('ArrowDown');
    const kbAfterDown = await readPopoverState(page);
    assert.equal(kbAfterDown.activeCount, 1);
    await page.keyboard.press('Enter');
    await page.locator('#mw-predict-popover').waitFor({ state: 'hidden' });
    assert.equal(await page.locator('input[data-row="r2"][data-field="name"]').inputValue(), kbState.names[0]);
    checks.push(`Escape closes & ArrowDown+Enter fills "${kbState.names[0]}"`);

    assert.deepEqual(errors, [], `不应产生控制台/页面错误: ${errors.join('; ')}`);
    console.log(JSON.stringify({ status: 'PASS', checks, lazyLibraryRequests: loadedLibraryReqs }));
  } finally {
    await browser.close();
    await new Promise((resolve) => previewServer.httpServer.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
