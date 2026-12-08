/* Batch 2B 定向端到端验证（#7 单瓶库存精简与按需撞重确认 + #8 门禁与备份恢复人话化）。隔离随机端口，绝不触碰 4173。 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}

const ready = page => page.waitForFunction(() => !document.querySelector('.app-shell')?.inert);
const saved = page => page.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');

async function openToolbox(page, selector) {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) {
    await page.locator('#toolbox-menu > summary').click();
  }
  await page.locator(selector).click();
}

async function readDownload(page, trigger) {
  const pending = page.waitForEvent('download');
  await trigger();
  return fs.readFile(await (await pending).path(), 'utf8');
}

async function assertInViewport(locator, label) {
  await locator.waitFor({ state: 'visible' });
  const ok = await locator.evaluate(el => {
    const b = el.getBoundingClientRect();
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
    return b.width > 0 && b.height > 0 && b.left >= 0 && b.top >= 0
      && b.right <= innerWidth + 1 && b.bottom <= innerHeight + 1
      && Boolean(hit && (hit === el || el.contains(hit)));
  });
  assert.equal(ok, true, `${label} 应完整可见且无裁切`);
}

(async () => {
  const vite = await import('vite');
  const devServer = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await devServer.listen();
  const previewServer = await vite.preview({ preview: { host: '127.0.0.1', port: 0, strictPort: true } });

  const devUrl = 'http://127.0.0.1:' + devServer.httpServer.address().port;
  const prodUrl = 'http://127.0.0.1:' + previewServer.httpServer.address().port;
  const checks = [];
  const errors = [];

  const browser = await playwright.chromium.launch({ channel: 'chrome', headless: true });
  try {
    // =========================================================================
    // 1. Task #7（隔离可写环境）：精简表单 + 可写态隐藏横幅 + 新增撞重/归档恢复撞重一键确认持久化
    // =========================================================================
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, acceptDownloads: true });
    await ctx.route('**/*', route => {
      const reqUrl = route.request().url();
      if (!/^https?:/.test(reqUrl) || new URL(reqUrl).origin === devUrl) return route.continue();
      return route.abort();
    });
    const page = await ctx.newPage();
    page.setDefaultTimeout(12_000);
    page.on('pageerror', e => errors.push(String(e)));
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });

    await page.goto(devUrl);
    await ready(page);
    await saved(page);

    await openToolbox(page, '#btn-manage-inventory');
    await page.locator('#manage-status').filter({ hasText: /已读取/ }).waitFor();

    // 正常可写态隐藏顶部横幅
    assert.equal(await page.locator('#manage-boundary').isVisible(), false, '正常可写态下顶部 #manage-boundary 应隐藏');

    await page.locator('[data-manage="add"]').click();
    // 确认无常驻 reason 输入框，高频 6 项首屏可见，低频字段默认收在折叠 #manage-more 内
    assert.equal(await page.locator('#manage-form [name="reason"]').count(), 0, '表单中不应常驻独立瓶理由框');
    for (const key of ['name', 'cas', 'mw', 'bottle', 'location', 'purity', 'spec', 'notes']) {
      assert.equal(await page.locator(`#manage-form [name="${key}"]`).isVisible(), true, `高频字段 ${key} 应首屏可见`);
    }
    assert.equal(await page.locator('#manage-more').evaluate(el => el.open), false, '「更多信息」应默认折叠');
    for (const key of ['batch', 'supplier', 'room', 'storage', 'scope', 'method']) {
      assert.equal(await page.locator(`#manage-form [name="${key}"]`).isVisible(), false, `低频字段 ${key} 应默认折叠隐藏`);
    }

    // 展开「更多信息」填入低频字段并保存首瓶
    await page.locator('#manage-more > summary').click();
    assert.equal(await page.locator('#manage-form [name="batch"]').isVisible(), true);
    await page.locator('#manage-form [name="name"]').fill('无水四氢呋喃');
    await page.locator('#manage-form [name="cas"]').fill('109-99-9');
    await page.locator('#manage-form [name="mw"]').fill('72.11');
    await page.locator('#manage-form [name="bottle"]').fill('THF-001');
    await page.locator('#manage-form [name="location"]').fill('干燥柜 A1');
    await page.locator('#manage-form [name="spec"]').fill('500 mL');
    await page.locator('#manage-form [name="batch"]').fill('LOT-2026A');
    await page.locator('button[type="submit"][form="manage-form"]').click();
    await page.locator('#manage-status').filter({ hasText: '库存瓶已保存' }).waitFor();

    // 新增撞重瓶（同瓶号 THF-001）：弹出轻量确认框，预填「独立新瓶」，一键确认保存
    await page.locator('[data-manage="add"]').click();
    assert.equal(await page.locator('#manage-more').evaluate(el => el.open), false, '新建下一瓶时「更多信息」应重置折叠');
    await page.locator('#manage-form [name="name"]').fill('无水四氢呋喃');
    await page.locator('#manage-form [name="bottle"]').fill('THF-001');
    await page.locator('#manage-form [name="location"]').fill('干燥柜 A2');
    await page.locator('button[type="submit"][form="manage-form"]').click();
    const dupDlg = page.getByRole('dialog', { name: '检测到同类库存瓶' });
    await dupDlg.waitFor({ state: 'visible' });
    assert.equal(await dupDlg.locator('[name="reason"]').inputValue(), '独立新瓶');
    await dupDlg.getByRole('button', { name: '确认保存', exact: true }).click();
    await dupDlg.waitFor({ state: 'hidden' });
    await page.locator('#manage-status').filter({ hasText: '库存瓶已保存' }).waitFor();

    // 删除（归档）第 2 瓶时确认文案含「移入归档 / 完整备份」，归档后恢复再触发撞重确认并自定义备注
    await page.locator('#manage-items button[data-item-id]').filter({ hasText: '干燥柜 A2' }).first().click();
    let archivePromptText = '';
    page.once('dialog', async d => { archivePromptText = d.message(); await d.accept(); });
    await page.locator('[data-manage="archive"]').click();
    await page.locator('#manage-status').filter({ hasText: '库存瓶已归档' }).waitFor();
    assert.match(archivePromptText, /移入归档.*完整备份/);

    await page.locator('#manage-archived').check();
    await page.locator('#manage-items button[data-item-id]').filter({ hasText: '干燥柜 A2' }).first().click();
    page.once('dialog', d => d.accept());
    await page.locator('[data-manage="archive"]').click();
    const restoreDupDlg = page.getByRole('dialog', { name: '检测到同类库存瓶' });
    await restoreDupDlg.waitFor({ state: 'visible' });
    await restoreDupDlg.locator('[name="reason"]').fill('新开封无水');
    await restoreDupDlg.getByRole('button', { name: '确认保存', exact: true }).click();
    await restoreDupDlg.waitFor({ state: 'hidden' });
    await page.locator('#manage-status').filter({ hasText: '库存瓶已恢复' }).waitFor();
    await page.locator('[data-manage="close"]').click();

    // 导出完整备份与单反应备份，核验默认理由与自定义理由已持久化
    const fullJson = await readDownload(page, () => openToolbox(page, '#btn-backup-full-export'));
    const fullParsed = JSON.parse(fullJson);
    const refs = fullParsed.data.inventory.items.flatMap(it => it.dataSources.map(s => s.reference));
    assert.ok(refs.some(r => r.includes('独立库存确认 独立新瓶')), `完整备份应持久化默认独立瓶理由，实测 ${JSON.stringify(refs)}`);
    assert.ok(refs.some(r => r.includes('独立库存确认 新开封无水')), `完整备份应持久化归档恢复自定义理由，实测 ${JSON.stringify(refs)}`);
    assert.ok(fullParsed.data.inventory.items.some(it => it.batchNumber === 'LOT-2026A'), '折叠区内的批号应正常保存');
    const singleJson = await readDownload(page, () => openToolbox(page, '#btn-backup-export'));
    checks.push('Task #7: 6 high-frequency fields + collapsed more section, hidden writable boundary, on-demand duplicate confirm for add & unarchive persisted');

    // =========================================================================
    // 2. Task #8（隔离可写环境，1280×720 矮屏）：本地时间、技术详情折叠、单反应取消文案、报错完整 title
    // =========================================================================
    await page.locator('#backup-file').setInputFiles({ name: 'full.json', mimeType: 'application/json', buffer: Buffer.from(fullJson) });
    const previewDlg = page.locator('#backup-preview');
    await previewDlg.waitFor({ state: 'visible' });
    const metaText = await page.locator('#backup-meta').innerText();
    assert.match(metaText, /\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}/, `备份时间应为本地可读格式，实测 ${metaText}`);
    assert.doesNotMatch(metaText, /T\d{2}:\d{2}:\d{2}.*Z/, '顶部摘要不应直接暴露原始 UTC 时间串');
    assert.equal(await page.locator('#backup-tech-details').evaluate(el => el.open), false, '技术详情应默认折叠');
    assert.doesNotMatch(await page.locator('#backup-summary').innerText(), /密度参考|正式回执/, '主摘要不应堆砌底层表计数');
    assert.equal(await page.locator('#backup-cancel').innerText(), '取消，不替换');
    // 1280×720 矮屏下勾选框与底部按钮一眼可见、零裁切
    await assertInViewport(page.locator('#backup-ack-label'), '1280x720 防覆盖勾选框');
    await assertInViewport(page.locator('#backup-cancel'), '1280x720 取消按钮');
    await assertInViewport(page.locator('#backup-confirm'), '1280x720 确认按钮');
    // 展开技术详情可见底层表计数与修订号
    await page.locator('#backup-tech-details > summary').click();
    assert.match(await page.locator('#backup-tech-body').innerText(), /密度参考.*正式回执/);
    await page.locator('#backup-cancel').click();
    await previewDlg.waitFor({ state: 'hidden' });

    // 旧版替换式单反应备份（formatVersion=1）：取消按钮仍为「取消，不替换」
    await page.locator('#backup-file').setInputFiles({ name: 'single-v1.json', mimeType: 'application/json', buffer: Buffer.from(singleJson) });
    await previewDlg.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#backup-cancel').innerText(), '取消，不替换', '替换式反应备份取消按钮应保留「取消，不替换」');
    await page.locator('#backup-cancel').click();
    await previewDlg.waitFor({ state: 'hidden' });

    // 单反应无损新增备份（formatVersion=8）：取消按钮文案为「取消」
    const standaloneObj = JSON.parse(singleJson);
    standaloneObj.formatVersion = 8;
    standaloneObj.data.reaction.schemaVersion = 4;
    await page.locator('#backup-file').setInputFiles({ name: 'single-v8.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(standaloneObj)) });
    await previewDlg.waitFor({ state: 'visible' });
    assert.equal(await page.locator('#backup-cancel').innerText(), '取消', '单反应无损新增导入取消按钮应为「取消」');
    assert.equal(await page.locator('#backup-confirm').innerText(), '导入为新反应');
    assert.match(await page.locator('#backup-foot-status').innerText(), /新增为独立反应/);
    await page.locator('#backup-cancel').click();
    await previewDlg.waitFor({ state: 'hidden' });

    // 校验失败时，#backup-status 具备完整 title 且镜像到主状态栏 #message
    await page.locator('#backup-file').setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{bad-json') });
    await page.locator('#backup-status').filter({ hasText: '备份操作失败' }).waitFor();
    const statusTitle = await page.locator('#backup-status').getAttribute('title');
    const statusText = await page.locator('#backup-status').innerText();
    assert.equal(statusTitle, statusText, '#backup-status 的 title 应包含完整报错全文');
    assert.equal(await page.locator('#message').innerText(), statusText, '报错应同步展示在主状态消息条避免 240px 截断');
    await ctx.close();

    // =========================================================================
    // 3. Task #8（生产非固定地址门禁验证）：人话文案 + 明确给出 http://127.0.0.1:4173 + 零黑话 + 写入仍阻断
    // =========================================================================
    const prodCtx = await browser.newContext({ viewport: { width: 1280, height: 720 } });
    const prodPage = await prodCtx.newPage();
    prodPage.on('pageerror', e => errors.push(String(e)));
    await prodPage.goto(prodUrl);
    await ready(prodPage);

    // 库存管理只读门禁横幅可见且说人话
    await openToolbox(prodPage, '#btn-manage-inventory');
    await prodPage.locator('#manage-status').filter({ hasText: /已读取/ }).waitFor();
    assert.equal(await prodPage.locator('#manage-boundary').isVisible(), true, '只读门禁态下 #manage-boundary 必须可见');
    const gateBanner = await prodPage.locator('#manage-boundary').innerText();
    assert.match(gateBanner, /当前地址仅可预览.*http:\/\/127\.0\.0\.1:4173/);
    assert.doesNotMatch(gateBanner, /发布授权|隔离验收/);
    assert.equal(await prodPage.locator('[data-manage="add"]').isDisabled(), true);
    await prodPage.locator('[data-manage="close"]').click();

    // 完整备份恢复门禁预览说人话且禁用确认按钮
    await prodPage.locator('#backup-file').setInputFiles({ name: 'full.json', mimeType: 'application/json', buffer: Buffer.from(fullJson) });
    await prodPage.locator('#backup-preview').waitFor({ state: 'visible' });
    const backupGateText = await prodPage.locator('#backup-summary').innerText();
    assert.match(backupGateText, /当前地址仅可预览.*http:\/\/127\.0\.0\.1:4173/);
    assert.doesNotMatch(backupGateText, /发布授权|隔离验收/);
    assert.equal(await prodPage.locator('#backup-confirm').isDisabled(), true);
    await prodPage.locator('#backup-cancel').click();
    await prodCtx.close();

    checks.push('Task #8: plain gate messages with 127.0.0.1:4173, local backup time, collapsed tech details, 1280x720 unobstructed ack, standalone cancel label, full error title');

    assert.deepEqual(errors, [], `不应有页面错误: ${errors.join('; ')}`);
    console.log(JSON.stringify({ status: 'PASS', checks, errors }, null, 2));
  } finally {
    await browser.close();
    await new Promise(resolve => previewServer.httpServer.close(resolve));
    await devServer.close();
  }
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
