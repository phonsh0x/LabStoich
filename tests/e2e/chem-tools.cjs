const path = require('node:path');
/* 使用新建浏览器上下文和合成数据，固定 Origin 仅用于测试完整恢复。 */
const assert = require('node:assert/strict');
const { mkdir, readFile, writeFile } = require('node:fs/promises');
const { read, utils } = require('xlsx');
const { playwright, ready, saved, readDownload } = require('./inventory-management.cjs');
const { choose, processServer } = require('./inventory-release.cjs');

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
const dialog = (page, name) => page.getByRole('dialog', { name, exact: typeof name === 'string' });
const field = (scope, name) => scope.locator('[name="' + name + '"]');
const panel = page => page.locator('#project-panel');
const openToolbox = async (page, selector) => {
  if (!(await page.locator('#toolbox-menu').evaluate(el => el.open))) await page.locator('#toolbox-menu > summary').click();
  await page.locator(selector).click();
};
const download = page => readDownload(page, () => openToolbox(page, '#btn-backup-full-export'));

async function fill(scope, data) {
  for (const [name, value] of Object.entries(data)) await field(scope, name).fill(String(value));
}

async function tool(page, name) {
  await openToolbox(page, '#btn-chem-tools');
  await button(dialog(page, '计算工具'), name).click();
  return dialog(page, name);
}

async function closeTool(page, scope) {
  await button(scope, '关闭').click();
  await button(dialog(page, '计算工具'), '关闭').click();
}

async function expectText(locator, text) {
  await locator.filter({ hasText: text }).waitFor();
}

async function tests(page, url) {
  const checks = [];
  await page.goto(url);
  await ready(page);
  await saved(page);
  const original = JSON.parse(await download(page));
  const count = original.data.workspace.records.length;
  const formula = await tool(page, '分子式与质谱');
  await fill(formula, { formula: 'C6H12O6', observed: 181.0707, ppmThreshold: 3 });
  await button(formula, '计算').click();
  await expectText(formula.locator('output'), '180.156 g/mol');
  await expectText(formula.locator('output'), '181.070665');
  await button(formula, '复制结果').click();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /单同位素精确质量/);
  await button(formula, '关联质谱结果到实验备注…').click();
  await button(dialog(page, '确认追加质谱结果'), '确认追加').click();
  await button(formula, '应用平均摩尔质量…').click();
  const destination = dialog(page, '应用平均摩尔质量');
  await field(destination, 'target').selectOption('row:r1');
  await button(destination, '查看应用内容').click();
  await button(dialog(page, '确认填入投料行'), '确认填充').click();
  await button(formula, '从化合物库选取').click();
  const picker = formula.locator('input[list]');
  await picker.fill('64-17-5');
  await picker.press('Tab');
  assert.equal(await field(formula, 'formula').inputValue(), 'C2H6O');
  await button(formula, '计算').click();
  await expectText(formula.locator('output'), '46.069 g/mol');
  await button(formula, '质量差').click();
  await field(formula, 'mode').selectOption('mz');
  await field(formula, 'leftIon').selectOption('custom');
  await field(formula, 'rightIon').selectOption('custom');
  await fill(formula, { left: 101.007276452321, right: 99.99945142009095, 'left:add': 'H',
    'right:molecules': 2, 'right:charge': 2 });
  await button(formula, '计算').click();
  await expectText(formula.locator('output'), '起始中性质量 100 Da');
  await expectText(formula.locator('output'), '比较中性质量 100 Da');
  await closeTool(page, formula);
  assert.equal(await page.locator('input[data-row=r1][data-field=mw]').inputValue(), '180.156');
  checks.push('分子式、独立离子反推、库联动、平均质量填充、剪贴板与实验备注');

  const independent = await tool(page, '产率计算');
  await fill(independent, { 'reactant-1:mw': 100, 'reactant-1:amount': 200,
    'reactant-1:coefficient': 1, 'product:mw': 200, 'product:amount': 300, 'product:coefficient': 1 });
  await button(independent, '计算').click();
  await expectText(independent.locator('output'), '分离产率：75 %');
  await closeTool(page, independent);
  assert.equal(JSON.parse(await download(page)).data.workspace.records.length, count);
  checks.push('独立产率为 75%，且未创建反应记录');

  const solution = await tool(page, '溶液配制与稀释');
  await fill(solution, { mw: 100, purity: 80, desired: 20, volume: 100 });
  await button(solution, '计算').click();
  await expectText(solution.locator('output'), '最终定容至 100 mL');
  await expectText(solution.locator('output'), '实际试剂质量 250 mg');
  await button(solution, '梯度稀释').click();
  await field(solution, 'mode').selectOption('serial');
  await fill(solution, { stock: 100, targets: '50,25,12.5', volume: 1, min: 600 });
  await button(solution, '计算').click();
  await expectText(solution.locator('output'), '0.875');
  const [downloaded] = await Promise.all([page.waitForEvent('download'), button(solution, '导出 Excel').click()]);
  const workbook = read(await readFile(await downloaded.path()));
  const cells = utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
  assert.equal(cells[1][4], 0.875);
  await closeTool(page, solution);
  checks.push('按质量纯度定容、梯度守恒与实际 Excel 下载');

  await page.locator('#reaction-name').fill('合成化学工具验证');
  await page.locator('input[data-row=r1][data-field=name]').fill('合成参考物');
  await page.locator('input[data-row=r1][data-field=mw]').fill('100');
  await button(buttonScope(page), '商品溶液投料').click();
  const feed = dialog(page, /商品溶液投料 ·/);
  await fill(feed, { concentration: 2, source: '合成瓶签规格' });
  await button(feed, '计算').click();
  await button(feed, '仅应用规格…').click();
  await button(dialog(page, '确认应用商品溶液计量'), '确认应用').click();
  await feed.waitFor({ state: 'hidden' });
  await page.locator('#detail-panel input[data-detail=actualVolumeUL]').fill('1000');
  await saved(page);
  await button(panel(page), '当前实验详情').click();
  const details = dialog(page, /实验详情 ·/);
  await fill(details, { product: '合成产物', productMw: 200, yield: 71, yieldBasis: '合成手动依据' });
  await button(details, '确认产率依据').click();
  const basis = dialog(page, '确认自动产率的投料依据');
  await fill(basis, { productCoefficient: 1, 'coefficient:r1': 1 });
  await expectText(basis.locator('output'), '2 mmol');
  await button(basis, '确认应用').click();
  await button(details, '保存实验详情').click();
  await details.waitFor({ state: 'hidden' });
  await saved(page);
  await page.reload(); await saved(page);
  await button(panel(page), '当前实验详情').click();
  const reopened = dialog(page, /实验详情 ·/);
  await fill(reopened, { productMass: 300 });
  await expectText(reopened.locator('output'), '实际产物：1.5 mmol');
  await expectText(reopened.locator('output'), '分离产率：75 %');
  await button(reopened, '保存实验详情').click();
  await reopened.waitFor({ state: 'hidden' });
  await saved(page);
  checks.push('商品溶液 2 mmol，重进详情只填收得量得同一 75%');

  await concentrationPlan(page);
  checks.push('反应浓度双向与体积可加边界，规模调整保留实际体积');
  await recipes(page);
  checks.push('配方缩放、收藏、查找、导出及实验快照独立');
  const entry = panel(page).locator('li').filter({ has: button(page, '合成化学工具验证') });
  await button(entry, '反应操作').click();
  await page.locator('.ps-context-menu').getByRole('menuitem', { name: '导出 Excel', exact: true }).click();
  const exportDialog = dialog(page, /导出.*Excel/);
  const [reactionDownload] = await Promise.all([page.waitForEvent('download'), button(exportDialog, '下载 .xlsx').click()]);
  const reactionXlsx = read(await readFile(await reactionDownload.path()));
  const reactionCells = JSON.stringify(utils.sheet_to_json(reactionXlsx.Sheets[reactionXlsx.SheetNames[0]], { header: 1 }));
  for (const label of ['自动分离产率', '关联配方快照', '瓶签浓度', '补充溶剂']) assert.ok(reactionCells.includes(label), label);
  checks.push('反应 Excel 包含商品浓度、自动产率、配方快照及补溶剂计划');

  const savedBackup = await download(page);
  const full = JSON.parse(savedBackup);
  assert.ok(full.formatVersion >= 7);
  assert.equal(full.data.reaction.reagents[0].actualVolumeUL, 1000);
  const record = full.data.workspace.records.find(r => r.id === full.data.workspace.head.activeId);
  assert.equal(record.experiment.yieldSetup.reactants[0].effectiveMmol, 2);
  assert.equal(record.experiment.productMass, '300');
  assert.equal(record.experiment.yield, '71');
  assert.equal(full.data.reaction.plan.baseline.value, 4);
  assert.equal(full.data.reaction.plan.concentration.value, 0.2);
  assert.equal(full.data.workspace.head.recipes[0].name, '更新的合成配方');
  assert.equal(record.experiment.recipeUses[0].recipe.name, '合成配方');
  assert.equal(record.experiment.recipeUses[0].target, 20);
  assert.match(record.experiment.notes, /181.070665/);
  await page.locator('#detail-panel input[data-detail=actualVolumeUL]').fill('500');
  await saved(page);
  assert.equal(JSON.parse(await download(page)).data.reaction.reagents[0].actualVolumeUL, 500);
  await choose(page, savedBackup);
  await page.locator('#backup-ack').check();
  await page.locator('#backup-confirm').click();
  await page.locator('#backup-preview').waitFor({ state: 'hidden' });
  await expectText(page.locator('#backup-status'), '恢复成功');
  const restored = JSON.parse(await download(page));
  assert.equal(restored.data.reaction.reagents[0].actualVolumeUL, 1000);
  assert.deepEqual(restored.data.workspace.head.recipes, full.data.workspace.head.recipes);
  assert.deepEqual(restored.data.workspace.records.find(row => row.id === record.id).experiment, record.experiment);
  checks.push('修改后完整恢复商品规格、投料、产率依据、配方及备注');
  await independentApply(page, count);
  checks.push('独立产率主动关联与创建反应，原实际投料保持完整');
  await standaloneBackup(page);
  checks.push('格式 8 导入为独立反应，失败导入保留工作区，手动产率保留');
  return { checks, backup: savedBackup };
}
async function standaloneBackup(page) {
  await button(panel(page), '合成化学工具验证').click();
  await page.waitForFunction(() => document.querySelector('#reaction-name').value === '合成化学工具验证');
  await saved(page);
  const initial = JSON.parse(await download(page)).data;
  const raw = await readDownload(page, () => openToolbox(page, '#btn-backup-export'));
  const file = JSON.parse(raw);
  assert.equal(file.formatVersion, 8);
  assert.match(file.applicationVersion, /^\d+\.\d+\.\d+$/);
  await choose(page, raw);
  const preview = page.locator('#backup-preview');
  await expectText(preview, '在默认项目中创建一条独立反应');
  assert.equal(await page.locator('#backup-ack').isVisible(), false);
  await button(preview, '导入为新反应').click();
  await preview.waitFor({ state: 'hidden' });
  await expectText(page.locator('#backup-status'), '恢复成功');
  const after = JSON.parse(await download(page)).data;
  const restored = after.workspace.records.find(r => r.id === after.workspace.head.activeId);
  assert.equal(restored.projectId, 'default-project');
  assert.notEqual(restored.id, initial.workspace.head.activeId);
  assert.deepEqual(restored.draft.reagents, file.data.reaction.reagents);
  assert.deepEqual(restored.experiment, {});
  assert.equal(after.workspace.records.length, initial.workspace.records.length + 1);
  for (const r of initial.workspace.records) assert.deepEqual(after.workspace.records.find(item => item.id === r.id), r);
  for (const key of ['projects', 'series', 'templates', 'counters', 'recipes']) assert.deepEqual(after.workspace.head[key], initial.workspace.head[key]);
  for (const key of ['inventory', 'layout', 'preferences']) assert.deepEqual(after[key], initial[key]);
  file.data.reaction.reagents[0].mode = 'invalid';
  await choose(page, JSON.stringify(file));
  await expectText(page.locator('#backup-status'), '备份操作失败');
  assert.equal(await preview.isVisible(), false);
  assert.deepEqual(JSON.parse(await download(page)).data, after);
}

async function independentApply(page, count) {
  const scope = await tool(page, '产率计算');
  await fill(scope, { 'reactant-1:name': '合成新原料', 'reactant-1:mw': 100, 'reactant-1:amount': 200,
    'reactant-1:coefficient': 1, 'product:name': '合成新产物', 'product:mw': 200, 'product:amount': 300, 'product:coefficient': 1 });
  await button(scope, '计算').click();
  await button(scope, '关联到已有反应…').click();
  await button(dialog(page, '选择目标反应'), '查看拟填内容').click();
  const apply = dialog(page, '确认应用计算结果');
  await expectText(apply, '合成新产物');
  await button(apply, '确认写入').click();
  await expectText(scope.locator('p[role=status]'), '已关联产率计算结果');
  await button(scope, '用此结果新建反应…').click();
  await button(dialog(page, '选择新反应归属'), '查看拟填内容').click();
  await button(apply, '确认写入').click();
  await expectText(scope.locator('p[role=status]'), '已新建包含产率的反应');
  await closeTool(page, scope);
  await saved(page);
  const result = JSON.parse(await download(page)).data;
  assert.equal(result.workspace.records.length, count + 1);
  const previous = result.workspace.records.find(row => row.draft.reactionName === '合成化学工具验证');
  assert.equal(previous.draft.reagents[0].actualVolumeUL, 1000);
  assert.equal(previous.experiment.yieldSetup.basis, 'manual');
  const newRecord = result.workspace.records.find(row => row.id === result.workspace.head.activeId);
  assert.equal(newRecord.draft.reagents[0].name, '合成新原料');
  assert.equal(newRecord.draft.reagents[0].actualMassMg, 200);
  assert.equal(newRecord.experiment.productMass, '300');
}

async function concentrationPlan(page) {
  const open = () => page.locator('#btn-reaction-concentration').click();
  await open();
  const scope = dialog(page, '反应浓度与溶剂用量');
  await fill(scope, { value: 0.2 });
  await field(scope, 'additive').selectOption('on');
  await scope.locator('[name=liquid][value=r1]').check();
  await button(scope, '计算').click();
  await expectText(scope.locator('output'), '估算补充溶剂 9 mL');
  await field(scope, 'kind').selectOption('volume');
  await fill(scope, { value: 0.5 });
  await button(scope, '计算').click();
  await expectText(scope.locator('output'), '无法通过继续加溶剂');
  assert.equal(await button(scope, '保存反应浓度计划…').count(), 0);
  await field(scope, 'kind').selectOption('molar');
  await fill(scope, { value: 0.2 });
  await button(scope, '计算').click();
  await button(scope, '保存反应浓度计划…').click();
  await button(dialog(page, '确认反应浓度计划'), '确认应用').click();
  await scope.waitFor({ state: 'hidden' });
  await button(panel(page), '计划规模').click();
  const plan = dialog(page, '计划规模与固定用量');
  await fill(plan, { scale: 4 });
  await button(plan, '保存计划').click();
  await plan.waitFor({ state: 'hidden' });
  await saved(page);
  await open();
  await button(scope, '计算').click();
  await expectText(scope.locator('output'), '最终体系总体积 20 mL');
  await expectText(scope.locator('output'), '估算补充溶剂 18 mL');
  await button(scope, '关闭').click();
}

async function recipes(page) {
  const scope = await tool(page, '实验配方');
  await button(scope, '新建配方').click();
  const form = dialog(page, '新建实验配方');
  await fill(form, { name: '合成配方', category: '测试', basis: 10, source: '合成来源', notes: '合成定容说明',
    'name:1': '合成组分', 'amount:1': 3 });
  await button(form, '添加组分').click();
  await fill(form, { 'name:2': '合成溶剂', 'amount:2': 10 });
  await field(form, 'method:2').selectOption('makeup');
  await button(form, '保存配方').click();
  await expectText(scope.getByRole('status').filter({ hasText: '已保存配方' }), '已保存配方');
  const target = scope.getByLabel('目标配制规模（mL）');
  await target.fill('20');
  const result = scope.locator('output');
  await expectText(result, '按基准比例 6 mL');
  await expectText(result, '定容至目标体积 20 mL');
  const [file] = await Promise.all([page.waitForEvent('download'), button(scope, '导出配方').click()]);
  const workbook = read(await readFile(await file.path()));
  const cells = JSON.stringify(utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { header: 1 }));
  assert.match(cells, /"合成组分",6,"mL"/);
  await button(scope, '关联到反应…').click();
  await button(dialog(page, '选择关联反应'), '查看关联内容').click();
  await button(dialog(page, '确认关联配方快照'), '确认关联').click();
  await expectText(scope.locator('p[role=status]'), '已保存到目标反应');
  await button(scope, '收藏配方').click();
  await button(scope, '取消收藏').waitFor();
  await scope.getByLabel('仅收藏').check();
  await scope.getByRole('searchbox').fill('合成来源不在搜索词');
  await expectText(scope.locator('ul'), '没有匹配');
  await scope.getByRole('searchbox').fill('合成配方');
  await button(scope, '编辑配方').click();
  const edit = dialog(page, '编辑实验配方');
  await fill(edit, { name: '更新的合成配方' });
  await button(edit, '保存配方').click();
  await button(scope, '更新的合成配方 · 测试').waitFor();
  await scope.getByLabel('仅收藏').uncheck();
  await button(scope, '复制配方').click();
  await button(dialog(page, '复制实验配方'), '保存配方').click();
  await button(scope, '更新的合成配方 副本 · 测试').waitFor();
  await button(scope, '归档配方').click();
  await button(scope, '更新的合成配方 副本 · 测试').waitFor({ state: 'hidden' });
  await scope.getByLabel('显示归档').check();
  await button(scope, '更新的合成配方 副本 · 测试 · 已归档').waitFor();
  await closeTool(page, scope);
}

const buttonScope = page => page.locator('#detail-panel');

async function run() {
  const channels = process.argv.slice(2);
  const mode = channels[0]?.startsWith('--') ? channels.shift() : '--preview';
  const target = mode === '--preview' ? null : path.resolve(channels.shift());
  let stop, targetUrl;
  if (mode === '--exe') { stop = await processServer(target, ['--no-browser'], process.cwd(), true); targetUrl = 'http://127.0.0.1:4173'; }
  else if (mode === '--zip') { stop = await processServer(process.execPath, ['serve-offline.mjs'], target); targetUrl = 'http://127.0.0.1:4173'; }
  else {
    assert.equal(mode, '--preview');
    const { createServer } = await import('vite');
    const server = await createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
    await server.listen();
    targetUrl = 'http://127.0.0.1:' + server.httpServer.address().port;
    stop = () => server.close();
  }
  const results = [];
  try {
    for (const channel of channels.length ? channels : ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel, headless: true });
      try {
        const context = await browser.newContext({ viewport: { width: 1536, height: 940 }, permissions: ['clipboard-read', 'clipboard-write'], acceptDownloads: true });
        const external = [];
        await context.route('**/*', route => {
          const url = route.request().url();
          if (!/^https?:/.test(url) || new URL(url).origin === targetUrl) return route.continue();
          external.push(url);
          return route.abort();
        });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(String(error)));
        page.setDefaultTimeout(12_000);
        let result;
        try { result = await tests(page, targetUrl); }
        catch (error) {
          const directory = 'test-results/chemtools-v1.4';
          await mkdir(directory, { recursive: true });
          await page.screenshot({ path: directory + '/failure-' + channel + '.png' }).catch(() => {});
          const dialogs = await page.locator('dialog[open]').allInnerTexts();
          await writeFile(directory + '/failure-' + channel + '.json', JSON.stringify({ dialogs, errors }, null, 2));
          throw error;
        }
        assert.deepEqual(errors, []);
        assert.deepEqual(external, []);
        results.push({ channel, version: browser.version(), checks: result.checks, errors, external });
        await mkdir('test-results/chemtools-v1.4', { recursive: true });
        await writeFile('test-results/chemtools-v1.4/synthetic-full-backup.json', result.backup);
        await context.close();
      } finally { await browser.close(); }
    }
    const directory = 'test-results/chemtools-v1.4';
    await mkdir(directory, { recursive: true });
    await writeFile(directory + '/browser-report' + (target ? '-' + mode.slice(2) : '') + '.json', JSON.stringify(results, null, 2));
    console.log(JSON.stringify(results, null, 2));
  } finally { await stop(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
