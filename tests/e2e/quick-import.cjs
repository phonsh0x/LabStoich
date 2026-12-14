/* 极速导入 + 导后缺失体检与离线补全 E2E 实测（隔离随机端口，绝不触碰 4173）。 */
const assert = require('node:assert/strict');
const path = require('node:path');
const { utils, write } = require('xlsx');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

function makeQuickWorkbook() {
  const book = utils.book_new();
  utils.book_append_sheet(book, utils.aoa_to_sheet([
    ['课题组常用试剂清单'],
    ['序号', '名称', 'CAS', 'MW', '位置', '瓶号'],
    [1, '乙醇', '', '', '有机柜 A1', 'Q-001'],
    ['', '', '', '', '', ''], // 纯空行
    [2, '', '', '', '', ''], // 仅未映射序号列有值
    [3, '二氯甲烷', '', 84.99, '有机柜 A2', 'Q-002'], // 已有自定义 MW 84.99，绝不可被补全覆盖
    [4, '合成自定义新试剂X', '', '', '实验台 B3', 'Q-003'], // 内置库不存在，由 AI 离线粘贴补全
    [5, '', '', '', '废液区', 'Q-004'], // 缺品名但有位置/瓶号 -> 无法导入行
  ]), '试剂总表');
  // 附带一个空工作表，确认极速模式自动忽略空表
  utils.book_append_sheet(book, utils.aoa_to_sheet([]), '空白附表');
  return write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

async function openImport(page) {
  if (!(await page.locator('#toolbox-menu').evaluate((el) => el.open))) {
    await page.locator('#toolbox-menu > summary').click();
  }
  await page.locator('#btn-import').click();
  const dialog = page.locator('#import-root [role=dialog]');
  await dialog.waitFor({ state: 'visible' });
  return dialog;
}

(async () => {
  const vite = await import('vite');
  // 首次导入时不允许依赖预处理触发整页重载，避免正在核对的工作簿丢失。
  const devServer = await vite.createServer({
    mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true, hmr: false },
    optimizeDeps: { include: ['papaparse', 'saxes', 'xlsx', 'openchemlib'] },
  });
  await devServer.listen();
  const previewServer = await vite.preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });
  const browser = await playwright.chromium.launch({
    channel: process.env.LABSTOICH_BROWSER_CHANNEL || 'chrome',
    headless: true,
  });

  const checks = [];
  const errors = [];

  try {
    const isolatedUrl = 'http://127.0.0.1:' + devServer.httpServer.address().port;
    const prodUrl = 'http://127.0.0.1:' + previewServer.httpServer.address().port;

    // A. 生产产物首屏零懒加载 + 极速模式写门禁验证
    const prodCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const prodReqs = [];
    await prodCtx.route('**/*', (route) => {
      const reqUrl = route.request().url();
      if (!/^https?:/.test(reqUrl) || new URL(reqUrl).origin === prodUrl) {
        prodReqs.push(new URL(reqUrl).pathname);
        return route.continue();
      }
      return route.abort();
    });
    try {
      const prodPage = await prodCtx.newPage();
      prodPage.on('pageerror', (e) => errors.push(String(e)));
      await prodPage.goto(prodUrl, { waitUntil: 'networkidle' });
      await prodPage.waitForFunction(() => !document.querySelector('.app-shell')?.inert);
      assert.equal(prodReqs.some((p) => /library-|parse-workbook-|wizard-/i.test(p)), false, '首屏不应加载大库、解析器或导入向导');
      const prodDialog = await openImport(prodPage);
      await prodDialog.locator('#wizard-file').setInputFiles({
        name: 'gate-test.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: makeQuickWorkbook(),
      });
      await prodDialog.locator('[data-quick-summary]').waitFor({ state: 'visible' });
      assert.equal(await prodDialog.locator('[data-action="quick-commit"]').isDisabled(), true, '生产只读门禁下极速导入按钮必须禁用');
      assert.equal(prodReqs.some((p) => /library-/i.test(p)), false, '导入预览阶段不应加载 2.1MB 化合物库');
      checks.push('production lazy load clean + quick import write-gate enforced');
    } finally {
      await prodCtx.close();
    }

    // B. 隔离可写库：极速导入全流程 + 内置库一键补全 + AI 粘贴回填 + 刷新持久化与完整性校验
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const page = await ctx.newPage();
      page.on('pageerror', (e) => errors.push(String(e)));
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      await page.goto(isolatedUrl);
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.inert);

      const dialog = await openImport(page);
      // 默认即为极速模式，保留切换逐条核对入口
      assert.equal(await dialog.locator('[data-action="switch-detailed"]').isVisible(), true);

      await dialog.locator('#wizard-file').setInputFiles({
        name: 'quick-sample.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: makeQuickWorkbook(),
      });

      const summary = dialog.locator('[data-quick-summary]');
      await summary.waitFor({ state: 'visible' });
      const summaryText = await summary.innerText();
      assert.match(summaryText, /识别到\s*3\s*条可导入试剂/);
      assert.match(summaryText, /已自动跳过 2 个空行/);
      assert.match(summaryText, /1 条缺品名无法导入/);
      checks.push('step1 summary accurate: 3 importable, 2 blank skipped, 1 invalid skipped');

      // 确认一键导入
      await dialog.locator('[data-action="quick-commit"]').click();
      const health = dialog.locator('[data-quick-health]');
      await health.waitFor({ state: 'visible' });
      assert.equal(await health.locator('[data-missing-mw]').getAttribute('data-missing-mw'), '2');
      assert.equal(await health.locator('[data-missing-cas]').getAttribute('data-missing-cas'), '3');
      assert.equal(await health.locator('[data-missing-density]').getAttribute('data-missing-density'), '3');
      checks.push('step2 health check accurate: missing MW=2, CAS=3, density=3');

      // 补全办法一：内置 1,888 化合物库按需加载一键补全
      await dialog.locator('[data-action="quick-catalog-match"]').click();
      const catPreview = dialog.locator('[data-catalog-preview]');
      await catPreview.waitFor({ state: 'visible' });
      assert.match(await catPreview.innerText(), /可补全\s*2\s*条/);
      await dialog.locator('[data-action="quick-catalog-apply"]').click();
      await page.waitForFunction(() => document.querySelector('[data-missing-mw]')?.getAttribute('data-missing-mw') === '1');
      assert.equal(await health.locator('[data-missing-cas]').getAttribute('data-missing-cas'), '1');
      assert.equal(await health.locator('[data-missing-density]').getAttribute('data-missing-density'), '2');
      checks.push('method1 catalog backfill applied: missing MW 2->1, CAS 3->1, density 3->2');

      // 补全办法二：AI 提示词复制 + 粘贴回填（含 XSS 与已有值覆盖拦截测试）
      await dialog.locator('[data-action="quick-copy-prompt"]').click();
      const paste = dialog.locator('#quick-ai-paste');
      await paste.fill(JSON.stringify([{ name: '二氯甲烷', mw: 999.99, density: 1.326 }]));
      await dialog.locator('[data-action="quick-ai-parse"]').click();
      assert.match(await dialog.locator('[data-ai-preview]').innerText(), /冲突/);
      assert.equal(await dialog.locator('[data-action="quick-ai-apply"]').isDisabled(), true);
      const aiPayload = JSON.stringify([
        { name: '合成自定义新试剂X', mw: 215.32, cas: '108-88-3', density: 1.12 },
        { name: '二氯甲烷', mw: 84.99, density: 1.326 }, // 身份一致时允许补全密度
        { name: '<img src=x onerror=globalThis.__quickXss=1>', mw: 50 },
      ]);
      await dialog.locator('#quick-ai-paste').fill(aiPayload);
      await dialog.locator('[data-action="quick-ai-parse"]').click();
      const aiPreview = dialog.locator('[data-ai-preview]');
      await aiPreview.waitFor({ state: 'visible' });
      assert.match(await aiPreview.innerText(), /识别到\s*2\s*条可补全记录/);
      assert.equal(await page.evaluate(() => globalThis.__quickXss || 0), 0);

      await dialog.locator('[data-action="quick-ai-apply"]').click();
      await page.waitForFunction(() => document.querySelector('[data-missing-mw]')?.getAttribute('data-missing-mw') === '0');
      assert.equal(await health.locator('[data-missing-cas]').getAttribute('data-missing-cas'), '0');
      assert.equal(await health.locator('[data-missing-density]').getAttribute('data-missing-density'), '0');
      checks.push('method2 AI paste backfill applied: missing MW/CAS/density all -> 0, XSS blocked');

      await dialog.locator('[data-action="close"]').click();
      await dialog.waitFor({ state: 'detached' });

      // 刷新后验证持久化与全库完整性校验
      await page.reload();
      await page.waitForFunction(() => !document.querySelector('.app-shell')?.inert);
      const persisted = await page.evaluate(async () => {
        const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
        const { ISOLATED_IMPORT_DATABASE } = await import('/src/ui/import/access.ts');
        const repo = createInventoryRepository(indexedDB, ISOLATED_IMPORT_DATABASE);
        await repo.checkInventoryIntegrity();
        const archive = await repo.readInventoryArchive();
        const byName = Object.fromEntries(
          archive.compounds.map((c) => [c.preferredName, { mw: c.averageMolarMass?.value ?? null, cas: c.cas ?? null, sources: c.dataSources.length }]),
        );
        return { itemCount: archive.items.length, densityCount: archive.densityReferences.length, byName };
      });
      assert.equal(persisted.itemCount, 3);
      assert.ok(persisted.byName['乙醇']?.mw > 46 && persisted.byName['乙醇']?.cas === '64-17-5');
      assert.equal(persisted.byName['二氯甲烷']?.mw, 84.99, '原表已有 MW 84.99 绝不能被内置库或 AI 覆盖');
      assert.equal(persisted.byName['二氯甲烷']?.cas, '75-09-2');
      assert.equal(persisted.byName['合成自定义新试剂X']?.mw, 215.32);
      assert.equal(persisted.byName['合成自定义新试剂X']?.cas, '108-88-3');
      assert.ok(persisted.densityCount >= 1);
      checks.push('reload persistence + checkInventoryIntegrity PASS + existing MW preserved');
    } finally {
      await ctx.close();
    }

    assert.deepEqual(errors, [], `不应产生错误: ${errors.join('; ')}`);
    console.log(JSON.stringify({ status: 'PASS', checks }, null, 2));
  } finally {
    await browser.close();
    await new Promise((resolve) => previewServer.httpServer.close(resolve));
    await devServer.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
