/* Batch 2A 定向端到端验证（#5 / #6 / #9 / #11）。隔离随机端口，绝不触碰 4173。 */
const assert = require('node:assert/strict');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

const ready = page => page.waitForFunction(() => !document.querySelector('.app-shell')?.inert);
const saved = page => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name });

async function openToolbox(page, selector) {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) {
    await page.locator('#toolbox-menu > summary').click();
  }
  if (selector) await page.locator(selector).click();
}

async function assertSheetHeadNoOverlap(page, width) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const overflowX = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflowX <= 1, `${width}px 页面横向溢出: ${overflowX}`);
  const leftOverflow = await page.locator('.sheet-head-left').evaluate(el => el.scrollWidth - el.clientWidth);
  assert.ok(leftOverflow <= 1, `${width}px .sheet-head-left 内部溢出: ${leftOverflow}`);
  const boxes = await page.locator('.sheet-head button, .sheet-head select, .sheet-head .baseline-pill').evaluateAll(els =>
    els
      .filter(el => el.offsetParent !== null)
      .map(el => {
        const b = el.getBoundingClientRect();
        return { id: el.id || el.className, left: b.left, right: b.right, top: b.top, bottom: b.bottom, w: b.width, h: b.height };
      })
      .filter(b => b.w > 0 && b.h > 0),
  );
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i];
    assert.ok(a.left >= -1 && a.right <= width + 1, `${width}px 工具头控件越界: ${JSON.stringify(a)}`);
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j];
      const separated = a.right <= b.left + 1 || b.right <= a.left + 1 || a.bottom <= b.top + 1 || b.bottom <= a.top + 1;
      assert.ok(separated, `${width}px 工具头控件重叠: ${a.id} vs ${b.id}`);
    }
  }
}

(async () => {
  const vite = await import('vite');
  const server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
  const checks = [];
  const errors = [];
  const unexpectedConfirms = [];

  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    await context.route('**/*', route => {
      const reqUrl = route.request().url();
      if (!/^https?:/.test(reqUrl) || new URL(reqUrl).origin === origin) return route.continue();
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('dialog', async d => {
      unexpectedConfirms.push(`${d.type()}:${d.message()}`);
      await d.dismiss();
    });

    await page.goto(origin);
    await ready(page);
    await saved(page);

    // =========================================================================
    // 1. Task #5：工具头露出计划规模 & 产物与产率 + 三档零溢出 + 自动产率默认 1:1 + 独立产率零 confirm
    // =========================================================================
    for (const [w, h] of [[1440, 900], [1280, 720], [911, 512]]) {
      await page.setViewportSize({ width: w, height: h });
      assert.equal(await page.locator('#btn-reaction-plan').isVisible(), true, `${w}px 应可见计划规模入口`);
      assert.equal(await page.locator('#btn-reaction-yield').isVisible(), true, `${w}px 应可见产物与产率入口`);
      await assertSheetHeadNoOverlap(page, w);
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // 工具头点「计划规模」直接打开并保存
    await page.locator('#btn-reaction-plan').click();
    const planDlg = dialog(page, '计划规模与固定用量');
    await planDlg.locator('[name="scale"]').fill('2');
    await button(planDlg, '保存计划').click();
    await planDlg.waitFor({ state: 'hidden' });

    // 工具头点「产物与产率」直接打开实验详情并聚焦 productMass，默认按 1:1 出数且次要字段折叠
    await page.locator('#btn-reaction-yield').click();
    const details = dialog(page, /^实验详情 ·/);
    await details.waitFor({ state: 'visible' });
    assert.equal(
      await details.locator('[name="productMass"]').evaluate(el => el === document.activeElement),
      true,
      '点产物与产率入口应自动聚焦实际收得质量输入框',
    );
    assert.equal(await details.locator('.ls-yield-extra').evaluate(el => el.open), false, '手动产率次要区应默认折叠');
    await details.locator('[name="productMw"]').fill('200');
    await details.locator('[name="productMass"]').fill('300');
    // 演示基准行 r1 为 244.24 mg / 122.12 = 2 mmol -> 1:1 理论产物 2 mmol (400 mg)，300 mg => 75%
    await details.locator('output').filter({ hasText: '理论产物：2 mmol · 400 mg' }).waitFor();
    await details.locator('output').filter({ hasText: '分离产率：75 %' }).waitFor();
    await button(details, '取消').click();
    await details.waitFor({ state: 'hidden' });

    // 独立产率工具：默认预填 1:1，无「填写 1:1 计量关系」和 window.confirm
    await openToolbox(page, '#btn-tool-yield');
    const yieldDlg = dialog(page, '产率计算');
    assert.equal(await yieldDlg.locator('[name="reactant-1:coefficient"]').inputValue(), '1');
    assert.equal(await yieldDlg.locator('[name="product:coefficient"]').inputValue(), '1');
    assert.equal(await yieldDlg.getByRole('button', { name: '填写 1:1 计量关系' }).count(), 0);
    await yieldDlg.locator('[name="reactant-1:mw"]').fill('100');
    await yieldDlg.locator('[name="reactant-1:amount"]').fill('200');
    await yieldDlg.locator('[name="product:mw"]').fill('200');
    await yieldDlg.locator('[name="product:amount"]').fill('300');
    await button(yieldDlg, '计算').click();
    await yieldDlg.locator('output').filter({ hasText: '分离产率：75 %' }).waitFor();
    await button(yieldDlg, '关闭').click();
    await yieldDlg.waitFor({ state: 'hidden' });
    checks.push('Task #5: sheet-head plan/yield entry (3 viewports zero overlap), default 1:1 auto-yield, collapsed manual details, standalone yield 1:1 no confirm');

    // =========================================================================
    // 2. Task #6 & #11(工具箱)：直达 4 工具、点分组标题不关闭、分子式一步回填、商品溶液留空来源一键应用
    // =========================================================================
    await openToolbox(page);
    for (const sel of ['#btn-tool-mass-spectrum', '#btn-tool-solution', '#btn-tool-yield', '#btn-tool-recipe']) {
      assert.equal(await page.locator(sel).isVisible(), true, `工具箱应直接列出 ${sel}`);
    }
    assert.equal(await page.locator('#btn-chem-tools').count(), 0, '不应再有中转计算工具总览按钮');

    // 点分组标题和空白处不误关闭工具箱
    await page.locator('.toolbox-heading').first().click();
    assert.equal(await page.locator('#toolbox-menu').evaluate(el => el.open), true, '点击分组标题不应关闭工具箱');
    await page.locator('.toolbox-panel').click({ position: { x: 4, y: 4 } });
    assert.equal(await page.locator('#toolbox-menu').evaluate(el => el.open), true, '点击面板空白处不应关闭工具箱');

    // 选中 r2，点工具箱「分子式与质谱」一步回填平均 MW 到默认选中行 r2（无二段确认弹窗）
    await page.locator('input[data-row="r2"][data-field="name"]').click();
    await openToolbox(page, '#btn-tool-mass-spectrum');
    assert.equal(await page.locator('#toolbox-menu').evaluate(el => el.open), false, '点击菜单项后应关闭工具箱');
    const msDlg = dialog(page, '分子式与质谱');
    await msDlg.locator('[name="formula"]').fill('C6H12O6');
    await button(msDlg, '计算').click();
    assert.equal(await msDlg.locator('[name="applyTarget"]').inputValue(), 'row:r2', '应默认选中当前激活行 r2');
    await button(msDlg, '填入平均摩尔质量').click();
    assert.equal(await page.locator('dialog[open]').count(), 1, '一步回填不应再弹出二段确认弹窗');
    assert.equal(await page.locator('input[data-row="r2"][data-field="mw"]').inputValue(), '180.156');
    assert.match(await page.locator('#message').innerText(), /180\.156/);
    await button(msDlg, '关闭').click();
    await msDlg.waitFor({ state: 'hidden' });

    // 商品溶液投料：默认来源为「瓶签标注」，清空后实时预览 + 一键「应用到当前行」自动回退为「瓶签标注」
    await page.locator('input[data-row="r2"][data-field="name"]').click();
    await page.locator('#inspector-tab-detail').click();
    await button(page.locator('#detail-panel'), '商品溶液投料').click();
    const csDlg = dialog(page, /^商品溶液投料 ·/);
    assert.equal(await csDlg.locator('[name="source"]').inputValue(), '瓶签标注');
    await csDlg.locator('[name="source"]').fill('');
    await csDlg.locator('[name="concentration"]').fill('2');
    await csDlg.locator('output').filter({ hasText: '2 mol/L' }).waitFor();
    await csDlg.locator('output').filter({ hasText: '瓶签标注' }).waitFor();
    const previewText = await csDlg.locator('output').innerText();
    assert.doesNotMatch(previewText, /\b(mass|volume)\b/, '不应出现中英混杂的 mass/volume 文案');
    await button(csDlg, '应用到当前行').click();
    await csDlg.waitFor({ state: 'hidden' });
    assert.match(await page.locator('#message').innerText(), /商品溶液规格/);
    assert.match(await page.locator('#detail-panel').innerText(), /瓶签标注/);
    checks.push('Task #6 & toolbox: direct 4 chem tools, heading click keeps menu open, 1-step MS->row MW fill, commercial solution empty-source fallback & 1-click apply');

    // =========================================================================
    // 3. Task #9：新建反应归属当前项目 + 侧栏显隐/调宽/折叠不触发 inert 且刷新保留（独立 view.v2 键）
    // =========================================================================
    const panel = page.locator('#project-panel');
    await button(panel, '新建项目').click();
    const projDlg = dialog(page, '新建项目');
    await projDlg.locator('[name="name"]').fill('有机合成组');
    await projDlg.locator('[name="short"]').fill('ORG');
    await button(projDlg, '确定').click();
    const orgSection = panel.locator('section.ps-project').filter({ has: page.locator('.ps-group-title', { hasText: /^有机合成组$/ }) });
    await orgSection.waitFor();
    await orgSection.locator(':scope > .ps-group-head').getByRole('button', { name: '在此项目新建反应', exact: true }).click();
    await page.waitForFunction(() => /^ORG-\d{8}-001$/.test(document.querySelector('#reaction-name').value));
    await saved(page);

    // 在非默认项目下点顶部「新建反应」，应归属「有机合成组」(ORG-YYYYMMDD-002)
    await button(panel, '新建反应').click();
    await page.waitForFunction(() => /^ORG-\d{8}-002$/.test(document.querySelector('#reaction-name').value));
    await saved(page);

    // 安装 MutationObserver 监听 .app-shell 的 inert 属性变动
    await page.evaluate(() => {
      window.__inertHits = 0;
      const shell = document.querySelector('.app-shell');
      window.__inertObserver = new MutationObserver(() => {
        if (shell.inert) window.__inertHits++;
      });
      window.__inertObserver.observe(shell, { attributes: true, attributeFilter: ['inert'] });
    });

    // 折叠项目文件夹
    const orgToggle = orgSection.locator(':scope > .ps-group-head .ps-group-toggle');
    await orgToggle.click();
    assert.equal(await orgToggle.getAttribute('aria-expanded'), 'false', '项目文件夹应折叠');

    // 拖拽调宽侧栏
    const resizer = panel.locator('.ps-resizer');
    const rBox = await resizer.boundingBox();
    assert.ok(rBox && rBox.width > 0);
    await page.mouse.move(rBox.x + rBox.width / 2, rBox.y + 100);
    await page.mouse.down();
    await page.mouse.move(rBox.x + 60, rBox.y + 100, { steps: 5 });
    await page.mouse.up();
    const resizedWidth = Math.round((await panel.boundingBox()).width);
    assert.ok(resizedWidth >= 290, `拖拽后侧栏宽度应增加，实测 ${resizedWidth}`);

    // 收起再展开侧栏
    await page.locator('#toggle-project-panel').click();
    assert.equal(await panel.isVisible(), false);
    await page.locator('#toggle-project-panel').click();
    assert.equal(await panel.isVisible(), true);

    const inertHits = await page.evaluate(() => {
      window.__inertObserver.disconnect();
      return window.__inertHits;
    });
    assert.equal(inertHits, 0, `折叠/调宽/显隐侧栏绝不应触发 .app-shell[inert]，实测 ${inertHits}`);

    // 校验偏好键隔离：v2 存有 sidebarCollapsed/sidebarWidth，v1 未被污染
    const storageCheck = await page.evaluate(() => ({
      v1: JSON.parse(localStorage.getItem('labstoich.ui.preferences.v1') || 'null'),
      v2: JSON.parse(localStorage.getItem('labstoich.ui.view.v2') || 'null'),
    }));
    assert.ok(Array.isArray(storageCheck.v2?.sidebarCollapsed) && storageCheck.v2.sidebarCollapsed.length >= 1);
    assert.equal(storageCheck.v2?.sidebarWidth, resizedWidth);
    if (storageCheck.v1) {
      assert.deepEqual(Object.keys(storageCheck.v1).sort(), ['searchCollapsed', 'version']);
    }

    // 刷新页面后，折叠态和宽度仍保留
    await page.reload();
    await ready(page);
    await saved(page);
    const orgSectionReloaded = panel.locator('section.ps-project').filter({ has: page.locator('.ps-group-title', { hasText: /^有机合成组$/ }) });
    assert.equal(await orgSectionReloaded.locator(':scope > .ps-group-head .ps-group-toggle').getAttribute('aria-expanded'), 'false', '刷新后项目折叠态应保留');
    const reloadedWidth = Math.round((await panel.boundingBox()).width);
    assert.equal(reloadedWidth, resizedWidth, `刷新后侧栏宽度应保留 ${resizedWidth}，实测 ${reloadedWidth}`);
    checks.push('Task #9: new reaction inherits active project, sidebar collapse/resize/toggle triggers 0 inert & persists in view.v2 across reload');

    // =========================================================================
    // 4. Task #11：查库位「填入此瓶」回填 + 双态主题切换 + <880px 列管理面板行高切换
    // =========================================================================
    await openToolbox(page, '#btn-import');
    const wizard = page.locator('#import-root [role=dialog]');
    await wizard.waitFor({ state: 'visible' });
    await wizard.locator('[data-action="switch-detailed"]').click();
    await wizard.locator('#wizard-file').setInputFiles({
      name: 'batch2a-loc.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('名称,瓶号,位置\n合成定位试剂,B2A-099,西区柜 3-2'),
    });
    await wizard.getByText(/解析完成/).waitFor();
    for (let i = 0; i < 3; i++) await wizard.locator('[data-action="next"]').click();
    await wizard.locator('.preview-row').waitFor();
    await wizard.locator('[data-action="batch-unlinked"]').click();
    await wizard.locator('[data-action="next"]').click();
    await wizard.getByText('核对待提交计划').waitFor();
    await wizard.locator('[data-action="commit"]').click();
    await wizard.getByText(/测试库存已提交|正式库存已提交/).waitFor();
    await wizard.locator('[data-action="close"]').click();
    await wizard.waitFor({ state: 'hidden' });

    const firstRowId = await page.locator('#table-host tbody tr[data-row]').first().getAttribute('data-row');
    await page.locator(`input[data-row="${firstRowId}"][data-field="name"]`).fill('合成定位试剂');
    await page.locator('#btn-query-locations').click();
    const fillBtn = page.locator('#locator-results [data-fill-bottle]').first();
    await fillBtn.waitFor({ state: 'visible' });
    await fillBtn.click();
    assert.equal(await fillBtn.innerText(), '已填入');
    assert.match(await page.locator('#message').innerText(), /B2A-099/);
    assert.equal(await page.locator('#locator-results .locator-bottle').first().evaluate(el => el.open), false, '点击填入此瓶不应误展开详情卡片');
    // 打开列管理勾选瓶号与备注列，确认瓶号与库位备注已真实回填到主表该行
    await page.locator('#btn-columns').click();
    await page.locator('#column-panel input[data-column="bottle"]').check();
    await page.locator('#column-panel input[data-column="note"]').check();
    await page.locator('#column-panel [data-panel-close]').click();
    assert.equal(await page.locator(`input[data-row="${firstRowId}"][data-field="bottle"]`).inputValue(), 'B2A-099');
    assert.match(await page.locator(`input[data-row="${firstRowId}"][data-field="note"]`).inputValue(), /西区柜 3-2/);

    // 双态主题切换：1 次即切换，严格在 light ↔ dark 往返
    const t0 = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.locator('#btn-theme-toggle').click();
    const t1 = await page.evaluate(() => document.documentElement.dataset.theme);
    await page.locator('#btn-theme-toggle').click();
    const t2 = await page.evaluate(() => document.documentElement.dataset.theme);
    assert.notEqual(t1, t0, `首次点击主题按钮应立即切换，实测 ${t0} -> ${t1}`);
    assert.equal(t2, t0, `二次点击应切回初始主题（双态），实测 ${t0} -> ${t1} -> ${t2}`);

    // <880px 半屏下顶栏隐藏 #btn-density-toggle，列管理面板可切换紧凑/舒适行高
    await page.setViewportSize({ width: 820, height: 720 });
    assert.equal(await page.locator('#btn-density-toggle').isVisible(), false, '<880px 顶栏密度开关应隐藏');
    const rowCell = page.locator(`tr[data-row="${firstRowId}"] td[data-col="mmol"]`);
    const comfortH = Math.round((await rowCell.boundingBox()).height);
    await page.locator('#btn-columns').click();
    const colPanel = page.locator('#column-panel');
    await colPanel.waitFor({ state: 'visible' });
    await colPanel.locator('button[data-density="compact"]').click();
    const compactH = Math.round((await rowCell.boundingBox()).height);
    assert.ok(compactH <= 42 && compactH < comfortH, `列管理面板切紧凑应真实缩小行高: ${comfortH} -> ${compactH}`);
    await colPanel.locator('button[data-density="comfortable"]').click();
    const backH = Math.round((await rowCell.boundingBox()).height);
    assert.ok(backH >= 44, `列管理面板切回舒适应恢复行高: ${backH}`);
    checks.push('Task #11: reaction-locations 1-click bottle+location fill, strict light<->dark theme toggle, <880px column-panel density switch');

    assert.deepEqual(unexpectedConfirms, [], `不应出现意外 confirm 弹窗: ${JSON.stringify(unexpectedConfirms)}`);
    assert.deepEqual(errors, [], `不应有页面错误: ${errors.join('; ')}`);
    console.log(JSON.stringify({ status: 'PASS', checks, errors }, null, 2));
  } finally {
    await browser.close();
    await server.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
