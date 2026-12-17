/* 使用独立浏览器上下文、同源离线包和合成数据。 */
const assert = require('node:assert/strict');
const { assertColumnPreset } = require('./workbench-controls.cjs');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { read, utils } = require('xlsx');
const { playwright, ready, saved, readDownload } = require('./inventory-management.cjs');
const { origin: legacyOrigin, choose, processServer, isolatedContext, legacyPage } = require('./inventory-release.cjs');

const panel = page => page.locator('#project-panel');
const control = (page, name) => panel(page).getByRole('button', { name, exact: true });
const nameInput = page => page.locator('#reaction-name');
const rowField = (page, id, name) => page.locator('input[data-row="' + id + '"][data-field="' + name + '"]');
const reportDir = 'test-results/reaction-v1.3';
const waitName = (page, pattern) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('#reaction-name').value), pattern.source);
const waitFailed = page => page.waitForFunction(() => document.querySelector('#save-status').dataset.state === 'failed');
const openToolbox = async (page, selector) => {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator(selector).click();
};
const download = page => readDownload(page, () => openToolbox(page, '#btn-backup-full-export'));
const navigate = async (page, url) => { await page.goto(url); await ready(page); };
const projectSection = (page, name) => panel(page).locator('section.ps-project')
  .filter({ has: page.locator(':scope > .ps-group-head .ps-group-title', { hasText: new RegExp('^' + name + '$') }) }).first();
const seriesSection = (group, name) => group.locator('.ps-series')
  .filter({ has: group.page().locator('.ps-group-title', { hasText: new RegExp('^' + name + '$') }) }).first();
async function openContextMenu(page, trigger, itemName, viaKeyboard = false) {
  await trigger.click();
  const item = page.locator('.ps-context-menu').getByRole('menuitem', { name: itemName, exact: true });
  await item.waitFor();
  if (viaKeyboard) await item.press('Enter');
  else await item.click();
}

async function state(page, dbName = 'labstoich-reactions') {
  return page.evaluate(name => new Promise((resolve, reject) => {
    const open = indexedDB.open(name);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const tables = ['reactionWorkspace', 'reactionRecords', 'drafts'];
      const tx = database.transaction(tables);
      const reads = [tx.objectStore(tables[0]).get('state'), tx.objectStore(tables[1]).getAll(),
        tx.objectStore(tables[2]).get('current'), tx.objectStore(tables[2]).get('restore-pending')];
      tx.oncomplete = () => { database.close(); resolve(reads.map(request => request.result ?? null)); };
      tx.onabort = () => { database.close(); reject(tx.error); };
    };
  }), dbName);
}

async function restore(page, raw) {
  await choose(page, raw);
  await page.locator('#backup-ack').check();
  await page.locator('#backup-confirm').click();
  await page.locator('#backup-preview').waitFor({ state: 'hidden' });
  assert.match(await page.locator('#backup-status').textContent(), /恢复成功/);
}

async function project(page) {
  await control(page, '新建项目').click();
  const dialog = page.getByRole('dialog', { name: '新建项目' });
  await dialog.locator('[name=name]').fill('合成课题');
  await dialog.locator('[name=short]').fill('SYN');
  await dialog.getByRole('button', { name: '确定' }).click();
  const group = projectSection(page, '合成课题');
  await group.waitFor();
  return group;
}

async function p0(page, context, url, dbName = 'labstoich-reactions') {
  const checks = [];
  await navigate(page, url);
  await saved(page);
  await waitName(page, /^RXN-\d{8}-001$/);
  await nameInput(page).fill('合成来源反应');
  await rowField(page, 'r1', 'name').fill('合成基准');
  await rowField(page, 'r1', 'mw').fill('100');
  await rowField(page, 'r1', 'actual').fill('150');
  await control(page, '新建反应').click();
  await waitName(page, /^RXN-\d{8}-002$/);
  await saved(page);
  let [head, records] = await state(page, dbName);
  const original = records.find(row => row.draft.reactionName === '合成来源反应');
  assert.equal(original.draft.reagents[0].actualMassMg, 150);
  assert.notEqual(head.activeId, original.id);
  assert.equal(records.find(row => row.id === head.activeId).draft.reagents[0].actualMassMg, null);
  await control(page, '合成来源反应').press('Enter');
  await waitName(page, /^合成来源反应$/);
  assert.equal(await rowField(page, 'r1', 'actual').inputValue(), '150');
  checks.push('默认项目、名称序列、独立保存、编辑后立即切换和键盘打开');

  const group = await project(page);
  await group.locator(':scope > .ps-group-head').getByRole('button', { name: '在此项目新建反应', exact: true }).click();
  await waitName(page, /^SYN-\d{8}-001$/);
  const originalEntry = panel(page).locator('li.ps-rxn').filter({ has: page.getByRole('button', { name: '合成来源反应', exact: true }) });
  await openContextMenu(page, originalEntry.getByRole('button', { name: '反应操作', exact: true }), '复制为新反应');
  const copy = page.getByRole('dialog', { name: /复制为新反应/ });
  await copy.locator('[name=destination]').selectOption({ label: '合成课题' });
  await copy.locator('[name=scale]').fill('3');
  await copy.getByRole('button', { name: '确定' }).click();
  await waitName(page, /^SYN-\d{8}-002$/);
  await saved(page);
  const prior = await state(page, dbName);
  const copied = prior[1].find(row => row.id === prior[0].activeId);
  assert.deepEqual(copied.source, { kind: 'reaction', id: original.id });
  assert.equal(copied.draft.plan.baseline.value, 3);
  assert.equal(copied.draft.reagents[0].actualMassMg, null);
  assert.deepEqual(prior[1].find(row => row.id === original.id).draft, original.draft);
  await page.reload();
  await saved(page);
  await waitName(page, /^SYN-\d{8}-002$/);

  const peer = await context.newPage();
  await navigate(peer, url);
  await waitFailed(peer);
  assert.equal(await control(peer, '新建反应').isDisabled(), true);
  assert.equal(await nameInput(peer).inputValue(), copied.draft.reactionName);
  await peer.close();
  const beforeFault = await state(page, dbName);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'reactionRecords') throw new DOMException('synthetic quota', 'QuotaExceededError');
      return put.apply(this, args);
    };
    window.clearReactionFault = () => { IDBObjectStore.prototype.put = put; };
  });
  await control(page, '新建反应').click();
  await panel(page).getByRole('status').filter({ hasText: '空间不足' }).waitFor();
  assert.deepEqual(await state(page, dbName), beforeFault);
  await page.evaluate(() => window.clearReactionFault());
  await page.evaluate(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'labstoich.reaction.recovery.v1') throw new DOMException('synthetic journal failure', 'QuotaExceededError');
      return set.call(this, key, value);
    };
  });
  await control(page, '合成来源反应').click();
  await waitFailed(page);
  const interrupted = await state(page, dbName);
  assert.equal(interrupted[0].activeId, original.id);
  assert.ok(interrupted[3]);
  assert.equal(await control(page, '新建反应').isDisabled(), true);
  await page.reload();
  await saved(page);
  await waitName(page, /^合成来源反应$/);
  const resumed = await state(page, dbName);
  assert.deepEqual(resumed.slice(0, 3), interrupted.slice(0, 3));
  assert.equal(resumed[3], null);
  await control(page, copied.draft.reactionName).click();
  await waitName(page, /^SYN-\d{8}-002$/);
  checks.push('跨项目复制和规模调整、刷新恢复、编辑锁与事务配额失败回滚');
  checks.push('切换事务已提交后日志故障，阻写并在重启时安全重放');

  const archive = await download(page);
  assert.ok(JSON.parse(archive).formatVersion >= 5);
  await control(page, '新建反应').click();
  await waitName(page, /^SYN-\d{8}-003$/);
  await saved(page);
  await restore(page, archive);
  assert.equal((await state(page, dbName))[1].length, beforeFault[1].length);
  await control(page, '新建反应').click();
  await waitName(page, /^SYN-\d{8}-004$/);
  const keep = await download(page);
  const beforeProjectRemoval = (await state(page, dbName))[1].find(row => row.id === copied.id);
  const projectMenuBtn = () => group.locator(':scope > .ps-group-head').getByRole('button', { name: '项目操作', exact: true });
  await openContextMenu(page, projectMenuBtn(), '归档项目');
  await group.waitFor({ state: 'detached' });
  await control(page, '显示已归档').click();
  await group.waitFor();
  await openContextMenu(page, projectMenuBtn(), '恢复项目');
  await control(page, '隐藏归档').click();
  const confirmation = page.waitForEvent('dialog').then(dialog => {
    assert.match(dialog.message(), /3 条反应.*0 个系列/);
    return dialog.accept();
  });
  await openContextMenu(page, projectMenuBtn(), '删除项目');
  await confirmation;
  await group.waitFor({ state: 'detached' });
  const migrated = (await state(page, dbName))[1].find(row => row.id === copied.id);
  assert.deepEqual(migrated, { ...beforeProjectRemoval, projectId: 'default-project', seriesId: null });
  checks.push('完整备份恢复、计数器保全、项目归档恢复与删除安全迁移');

  await page.setViewportSize({ width: 1100, height: 750 });
  await panel(page).waitFor({ state: 'hidden' });
  await page.locator('#toggle-project-panel').press('Enter');
  await panel(page).waitFor({ state: 'visible' });
  await page.locator('#toggle-project-panel').press('Enter');
  await panel(page).waitFor({ state: 'hidden' });
  checks.push('窄窗口侧栏可用键盘开合');
  return { checks, keep };
}

async function excelDownload(page, openAction, amount = 'both', details = 'yes') {
  if (typeof openAction === 'function') await openAction();
  else await openAction.click();
  const dialog = page.getByRole('dialog', { name: '导出 Excel' });
  await dialog.locator('[name=amount]').selectOption(amount);
  await dialog.locator('[name=experiment]').selectOption(details);
  const waiting = page.waitForEvent('download');
  await dialog.getByRole('button', { name: '下载 .xlsx' }).click();
  const file = await waiting;
  assert.match(file.suggestedFilename(), /^LabStoich-.+-[0-9a-f]{8}\.xlsx$/);
  assert.doesNotMatch(file.suggestedFilename(), /[<>:"/\\|?*]/);
  const bytes = await readFile(await file.path());
  assert.deepEqual(bytes.subarray(0, 4), Buffer.from([0x50, 0x4b, 3, 4]));
  return read(bytes, { type: 'buffer' });
}

async function p1(page, url, dbName = 'labstoich-reactions') {
  const check = [];
  await navigate(page, url);
  const group = await project(page);
  const projectMenuBtn = () => group.locator(':scope > .ps-group-head').getByRole('button', { name: '项目操作', exact: true });
  await openContextMenu(page, projectMenuBtn(), '新建系列');
  const seriesDialog = page.getByRole('dialog', { name: '新建反应系列' });
  await seriesDialog.locator('[name=name]').fill('合成系列');
  await seriesDialog.locator('[name=description]').fill('独立合成描述');
  await seriesDialog.getByRole('button', { name: '确定' }).click();
  const series = seriesSection(group, '合成系列');
  await series.waitFor();
  await series.locator(':scope > .ps-group-head').getByRole('button', { name: '在此系列新建反应', exact: true }).click();
  await waitName(page, /^SYN-\d{8}-001$/);
  const title = '=合成反应/名称:*?';
  await nameInput(page).fill(title);
  const baseId = await page.locator('#table-host tbody tr[data-row]').first().getAttribute('data-row');
  await rowField(page, baseId, 'mw').fill('100');
  await rowField(page, baseId, 'actual').fill('65');
  await rowField(page, baseId, 'name').fill('=1+2');
  await saved(page);
  const seriesId = (await state(page, dbName))[0].series[0].id;
  let source = (await state(page, dbName))[1].find(row => row.draft.reactionName === title);
  assert.equal(source.seriesId, seriesId);
  const entry = () => panel(page).locator('li.ps-rxn').filter({ has: page.getByRole('button', { name: title, exact: true }) }).first();
  await entry().dragTo(group.locator(':scope > .ps-group-head'));
  await page.waitForFunction(async ({ id, db }) => {
    return new Promise((resolve, reject) => {
      const open = indexedDB.open(db);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const database = open.result;
        const tx = database.transaction('reactionRecords');
        const req = tx.objectStore('reactionRecords').get(id);
        tx.oncomplete = () => { database.close(); resolve(req.result?.seriesId === null); };
        tx.onabort = () => { database.close(); reject(tx.error); };
      };
    });
  }, { id: source.id, db: dbName });
  await openContextMenu(page, entry().getByRole('button', { name: '反应操作', exact: true }), '移动到…', true);
  const move = page.getByRole('dialog', { name: '移动 1 条反应' });
  await move.locator('[name=destination]').selectOption({ label: '合成课题 / 合成系列' });
  await move.getByRole('button', { name: '确定' }).click();
  const seriesEntry = series.getByRole('button', { name: title, exact: true });
  await seriesEntry.waitFor();
  assert.equal((await state(page, dbName))[1].find(row => row.id === source.id).seriesId, seriesId);
  check.push('系列建立、原生拖拽移动与键盘菜单迁回');

  await control(page, '当前实验详情').click();
  const experiment = page.getByRole('dialog', { name: /^实验详情/ });
  await experiment.locator('[name=status]').selectOption('已完成');
  await experiment.locator('[name=number]').fill('S-EC-012');
  await experiment.locator('[name=date]').fill('2026-11-28');
  await experiment.locator('[name=plannedTime]').fill('合成计划时长');
  await experiment.locator('[name=actualTime]').fill('合成实际时长');
  await experiment.locator('[name=notes]').fill('=C12+5 独立合成验证');
  await experiment.locator('.ls-yield-extra > summary').click();
  await experiment.locator('[name=yield]').fill('42.25');
  await experiment.locator('[name=yieldBasis]').fill('人工录入的合成参考底物及化学计量依据');
  await experiment.getByRole('button', { name: '保存实验详情' }).click();
  await entry().getByText(/已完成/).waitFor();
  await openContextMenu(page, entry().getByRole('button', { name: '反应操作', exact: true }), '收藏反应');
  await entry().getByRole('button', { name: '取消收藏', exact: true }).waitFor();
  const search = panel(page).getByLabel('搜索反应、试剂或项目');
  await search.fill('S-EC-012 独立合成验证');
  await control(page, title).waitFor();
  await control(page, '搜索筛选与排序').click();
  await panel(page).getByLabel('实验状态').selectOption('计划中');
  await control(page, title).waitFor({ state: 'detached' });
  await panel(page).getByLabel('实验状态').selectOption('已完成');
  await control(page, title).waitFor();
  await control(page, '重置筛选').click();
  await control(page, '清空搜索').click();
  await control(page, '收藏').click();
  await control(page, title).waitFor();
  check.push('实验详情、手动产率及依据、跨项目搜索筛选与收藏');

  const single = await excelDownload(page, () => openContextMenu(page, entry().getByRole('button', { name: '反应操作', exact: true }), '导出 Excel'));
  assert.equal(single.SheetNames.length, 1);
  const sheet = single.Sheets[single.SheetNames[0]];
  const rows = utils.sheet_to_json(sheet, { header: 1, raw: true });
  const header = rows.findIndex(row => row[0] === '试剂名称');
  assert.equal(rows[header + 1][rows[header].indexOf('实际质量（mg）')], 65);
  assert.equal(rows[header + 1][rows[header].indexOf('实际体积（µL）')], undefined);
  assert.equal(rows.find(row => row[0] === '实际产率（%，手动记录）')[1], 42.25);
  const untrusted = sheet['A' + (header + 2)];
  assert.equal(untrusted.v, '=1+2');
  assert.equal(untrusted.t, 's');
  assert.equal(untrusted.f, undefined);

  await openContextMenu(page, entry().getByRole('button', { name: '反应操作', exact: true }), '另存为模板');
  const template = page.getByRole('dialog', { name: '新建模板' });
  await template.locator('[name=name]').fill('合成模板甲');
  await template.locator('[name=category]').fill('合成分类');
  await template.getByRole('button', { name: '保存模板' }).click();
  await control(page, '从模板新建反应').click();
  const use = page.getByRole('dialog', { name: '从模板新建反应' });
  await use.locator('[name=destination]').selectOption({ label: '合成课题 / 合成系列' });
  await use.locator('[name=scale]').fill('2.25');
  await use.getByRole('button', { name: '确定' }).click();
  await waitName(page, /^SYN-\d{8}-002$/);
  let [head, records] = await state(page, dbName);
  const created = records.find(item => item.id === head.activeId);
  assert.deepEqual(created.source, { kind: 'template', id: head.templates[0].id });
  assert.equal(created.experiment.plannedTime, '合成计划时长');
  assert.equal(created.experiment.actualTime, undefined);
  assert.equal(created.experiment.yield, undefined);
  assert.equal(created.draft.reagents[0].actualMassMg, null);
  assert.equal(created.draft.plan.baseline.value, 2.25);
  source = records.find(item => item.id === source.id);
  assert.equal(source.draft.reagents[0].actualMassMg, 65);
  await control(page, '模板').click();
  await openContextMenu(page, control(page, '模板操作'), '编辑模板');
  const edit = page.getByRole('dialog', { name: '编辑模板' });
  await edit.locator('[name=plannedTime]').fill('合成更新计划');
  await edit.getByRole('button', { name: '保存模板' }).click();
  await control(page, '项目').click();
  const many = await excelDownload(page, () => openContextMenu(page, projectMenuBtn(), '导出项目 Excel'), 'plan', 'no');
  [head, records] = await state(page, dbName);
  assert.equal(head.templates[0].experiment.plannedTime, '合成更新计划');
  assert.deepEqual(records.find(item => item.id === created.id), created);
  assert.equal(many.SheetNames.length, 3);
  assert.equal(many.SheetNames[0], '项目总览');
  const projected = utils.sheet_to_json(many.Sheets[many.SheetNames[2]], { header: 1 }).flat();
  assert.ok(projected.includes('计划质量（mg）'));
  assert.ok(!projected.includes('实际质量（mg）') && !projected.includes('实验备注'));
  check.push('模板复用与版本独立，单个及项目真实 XLSX，来源和值类型、空值及公式安全');

  const archive = await download(page);
  await restore(page, archive);
  assert.deepEqual((await state(page, dbName))[0].templates, head.templates);
  assert.equal((await state(page, dbName))[1].find(item => item.id === source.id).favorite, true);
  const confirmation = page.waitForEvent('dialog').then(dialog => dialog.accept());
  await openContextMenu(page, series.locator(':scope > .ps-group-head').getByRole('button', { name: '系列操作', exact: true }), '删除系列');
  await confirmation;
  await series.waitFor({ state: 'detached' });
  assert.equal((await state(page, dbName))[1].find(item => item.id === created.id).seriesId, null);
  check.push('新备份保留模板及收藏，删除系列仅迁移反应');
  return check;
}

async function servePreview() {
  const { preview } = await import('vite');
  const server = await preview({ preview: { host: '127.0.0.1', port: 4173, strictPort: true } });
  return () => new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
}

async function validateLegacy(entry, version) {
  const page = await entry.legacy[version].context.newPage();
  await navigate(page, legacyOrigin);
  await saved(page);
  await page.locator('#inventory-single-mode').click();
  await page.locator('#search-input').fill('合成旧库存');
  await page.locator('#search-results').getByText('合成旧库存').waitFor();
  await waitName(page, /^合成 v1\.0 草稿$/);
  const [head, records] = await state(page);
  assert.equal(head.projects[0].id, 'default-project');
  assert.equal(records.length, 1);
  assert.equal(records[0].draft.reagents[0].actualMassMg, 120);
  await assertColumnPreset(page, 'solution');
  await page.reload();
  await saved(page);
  assert.equal((await state(page))[1].length, 1);
  await restore(page, entry.legacy[version].backup);
  assert.equal((await state(page))[1].length, 2);
  const updated = JSON.parse(await download(page));
  assert.equal(updated.data.inventory.items[0].inventoryItemId, 'v10-synthetic');
  assert.equal(updated.data.reaction.reagents[0].actualMassMg, 120);
  if (version === 2) {
    assert.equal(updated.data.inventory.compounds.find(row => row.preferredName === '合成自定义迁移')?.preferredName, '合成自定义迁移');
  }
  await page.close();
}

async function runStandalone() {
  const vite = await import('vite');
  const server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  const targetUrl = 'http://127.0.0.1:' + server.httpServer.address().port;
  const dbName = 'labstoich-import-ui-test-v2';
  const entries = [];
  try {
    for (const channel of ['chrome', 'msedge']) {
      entries.push({ browser: await playwright.chromium.launch({ channel, headless: true }), channel, checks: [], errors: [], external: [] });
    }
    async function context(entry) {
      const result = await entry.browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
      result.on('request', request => {
        const url = new URL(request.url());
        if (/^https?:/.test(url.protocol) && url.origin !== targetUrl) entry.external.push(request.url());
      });
      result.on('page', page => page.on('pageerror', error => entry.errors.push(error.message)));
      return result;
    }
    for (const entry of entries) {
      const suite = await context(entry);
      try {
        const page = await suite.newPage();
        const result = await p0(page, suite, targetUrl, dbName);
        entry.checks.push(...result.checks);
      } finally { await suite.close(); }
      const features = await context(entry);
      try {
        const featurePage = await features.newPage();
        entry.checks.push(...await p1(featurePage, targetUrl, dbName));
      } finally { await features.close(); }
    }
    const report = entries.map(({ channel, browser, checks, errors, external }) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      return { channel, version: browser.version(), checks, errors, external };
    });
    await mkdir(reportDir, { recursive: true });
    await writeFile(path.join(reportDir, 'project-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await Promise.all(entries.map(entry => entry.browser.close()));
    await server.close();
  }
}

async function run() {
  if (process.argv.length === 2) return runStandalone();
  assert.ok([5, 7, 8].includes(process.argv.length), '按 v1.0、v1.1、v1.2 顺序传入已解压的离线包目录，可追加候选 EXE、已解压候选 ZIP 和 v7 合成备份');
  const old = process.argv.slice(2, 5), [exe, currentZip, newBackupPath] = process.argv.slice(5), entries = [];
  const newer = newBackupPath ? await readFile(newBackupPath, 'utf8') : null;
  let stop;
  try {
    for (const channel of ['chrome', 'msedge']) {
      entries.push({ browser: await playwright.chromium.launch({ channel, headless: true }), channel, legacy: [], checks: [], errors: [], external: [] });
    }
    async function context(entry) {
      const result = await isolatedContext(entry.browser);
      result.on('request', request => { if (new URL(request.url()).origin !== legacyOrigin) entry.external.push(request.url()); });
      result.on('page', page => page.on('pageerror', error => entry.errors.push(error.message)));
      return result;
    }
    for (const [version, dir] of old.entries()) {
      stop = await processServer(process.execPath, ['serve-offline.mjs'], path.resolve(dir));
      for (const entry of entries) {
        const legacy = await context(entry), page = await legacyPage(legacy);
        await rowField(page, 'r1', 'actual').fill('120');
        await page.locator('#preset-select').selectOption('solution');
        if (version === 2) {
          await page.locator('#btn-compound-library').click();
          await page.locator('[data-catalog=new]').click();
          await page.locator('#catalog-custom [name=nameZh]').fill('合成自定义迁移');
          await page.locator('#catalog-custom [name=reference]').fill('合成回归来源');
          await page.locator('#catalog-custom button[type=submit]').click();
          await page.locator('#catalog-status').getByText(/已保存自定义化合物/).waitFor();
          await page.locator('[data-catalog=close]').click();
        }
        await saved(page);
        entry.legacy.push({ context: legacy, backup: await download(page) });
        await page.close();
      }
      await stop(); stop = undefined;
    }
    stop = exe ? await processServer(path.resolve(exe), ['--no-browser'], process.cwd(), true) : await servePreview();
    for (const entry of entries) {
      const suite = await context(entry);
      const page = await suite.newPage();
      const result = await p0(page, suite, legacyOrigin);
      entry.checks.push(...result.checks);
      entry.newBackup = result.keep;
      if (exe) {
        entry.transport = { context: suite, expected: await state(page) };
        await page.close();
      } else await suite.close();
      for (const version of old.keys()) {
        await validateLegacy(entry, version);
        entry.checks.push('同源 v1.' + version + ' 升级、重复启动、旧备份恢复及库存保留');
      }
      const features = await context(entry);
      const featurePage = await features.newPage();
      entry.checks.push(...await p1(featurePage, legacyOrigin));
      await features.close();
    }
    await stop(); stop = undefined;
    if (exe && currentZip) {
      for (const [label, executable, args, cwd, compiled] of [
        ['Windows EXE', path.resolve(exe), ['--no-browser'], process.cwd(), true],
        ['离线 ZIP', process.execPath, ['serve-offline.mjs'], path.resolve(currentZip), false],
      ]) {
        stop = await processServer(executable, args, cwd, compiled);
        for (const entry of entries) {
          const transport = entry.transport, page = await transport.context.newPage();
          await navigate(page, legacyOrigin);
          await saved(page);
          assert.deepEqual(await state(page), transport.expected);
          await nameInput(page).fill('合成同源切换 ' + label);
          await saved(page);
          transport.expected = await state(page);
          await page.close();
          entry.checks.push(label + ' 固定 Origin 下的多反应读取及保存');
        }
        await stop(); stop = undefined;
      }
    }
    for (const [version, dir] of old.entries()) {
      stop = await processServer(process.execPath, ['serve-offline.mjs'], path.resolve(dir));
      for (const entry of entries) {
        const isolated = await context(entry), page = await legacyPage(isolated);
        await choose(page, newer ?? entry.newBackup);
        await page.locator('#backup-status').filter({ hasText: '备份操作失败' }).waitFor();
        assert.equal(await page.locator('#backup-preview').isVisible(), false);
        const before = JSON.parse(await download(page));
        assert.equal(before.data.inventory.items[0].inventoryItemId, 'v10-synthetic');
        assert.equal(before.data.reaction.reactionName, '合成 v1.0 草稿');
        entry.checks.push('v1.' + version + ' 拒绝工作区 v' + (newer ? '7' : '5') + ' 备份，现有草稿及库存保留');
        await isolated.close();
      }
      await stop(); stop = undefined;
    }
    const report = entries.map(({ channel, browser, checks, errors, external }) => {
      assert.deepEqual(errors, []);
      assert.deepEqual(external, []);
      return { channel, version: browser.version(), checks, errors, external };
    });
    await mkdir(reportDir, { recursive: true });
    await writeFile(path.join(reportDir, 'project-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await Promise.all(entries.map(entry => entry.browser.close()));
    await stop?.();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
