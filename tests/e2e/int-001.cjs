/* 真实浏览器集成验收。使用本地Playwright，不下载浏览器或生产依赖。 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
let playwright;
try { playwright = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch (error) {
  if (process.env.LABSTOICH_PLAYWRIGHT_MODULE) throw error;
  playwright = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright'));
}
(async () => {
  const providedUrl = process.argv[2] || process.env.LABSTOICH_TEST_URL;
  let server = null;
  let testUrl = providedUrl;
  if (!testUrl) {
    const vite = await import('vite');
    server = await vite.createServer({ server: { host: '127.0.0.1', port: 0, strictPort: true } });
    await server.listen();
    testUrl = 'http://127.0.0.1:' + server.httpServer.address().port;
  }
  const browser = await playwright.chromium.launch({ channel: process.env.LABSTOICH_BROWSER_CHANNEL || 'chrome', headless: true });
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const errors = [], checks = [];
  page.on('pageerror', e => errors.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const input = (id, field) => page.locator(`input[data-row="${id}"][data-field="${field}"]`);
  const cell = (id, col) => page.locator(`tr[data-row="${id}"] td[data-col="${col}"]`);
  async function q(id, col, expected, unit) {
    assert.equal((await cell(id, col).locator('.q-value').innerText()).trim(), expected);
    if (unit) assert.equal((await cell(id, col).locator('.q-unit').innerText()).trim(), unit);
  }
  try {
    await page.goto(testUrl);
    await page.locator('.dose-table').waitFor();
    await page.evaluate(() => localStorage.clear()); await page.reload();
    const topUndo = page.locator('#btn-undo-delete-top');
    assert.equal(await topUndo.isDisabled(), true);
    assert.equal(await page.locator('#btn-add-row').isVisible(), true);
    await page.locator('#preset-select').selectOption('solution');
    await input('r1', 'mw').fill('200'); await input('r1', 'eq').fill('1.2'); await input('r1', 'actual').fill('120');
    await input('r2', 'mw').fill('200'); await input('r2', 'eq').fill('2.5');
    await q('r1', 'mmol', '0.600', '毫摩尔'); await q('r2', 'mmol', '1.250'); await q('r2', 'dose', '250.00', '毫克'); checks.push('non-1 base eq');
    await input('r2', 'mw').fill('100'); await q('r2', 'dose', '125.00');
    await input('r2', 'eq').fill('1.05'); await q('r2', 'mmol', '0.525'); await q('r2', 'dose', '52.50'); checks.push('MW and eq recompute');
    for (const invalidMw of ['', '0', '-1']) {
      await input('r2', 'mw').fill(invalidMw);
      await q('r2', 'mmol', '0.525', '毫摩尔'); await q('r2', 'dose', '—');
      assert.match(await page.locator('tr[data-row="r2"]').getAttribute('title'), /averageMolarMass/);
    }
    await input('r2', 'mw').fill('100'); await q('r2', 'dose', '52.50');
    checks.push('target missing zero negative MW preserves mmol and rejects mass');
    await input('r2', 'purity').fill('99'); await q('r2', 'dose', '53.03');
    const core = await page.evaluate(async () => {
      const { massFromAmount } = await import('/src/calculator/mass-amount.ts');
      const { weighingMassFromPureMass } = await import('/src/calculator/purity.ts');
      const pure = massFromAmount(0.525, { kind: 'average', value: 100, unit: 'g/mol' }, 'mg');
      return pure.status === 'success' ? weighingMassFromPureMass(pure.mass, 99) : pure;
    });
    assert.equal(core.status, 'success'); assert.equal(core.requiredWeighingMass.value.toFixed(2), await cell('r2', 'dose').locator('.q-value').innerText()); checks.push('99 percent vs actual core');
    await input('r1', 'eq').fill('1'); await input('r1', 'actual').fill('125'); await input('r1', 'purity').fill('80');
    await input('r2', 'mw').fill('200'); await input('r2', 'purity').fill('50');
    await q('r1', 'mmol', '0.500'); await q('r2', 'dose', '210.00'); checks.push('actual mass reverse + purity once');
    await page.locator('[data-action="toggle-mode"][data-row="r2"]').click(); await q('r2', 'dose', '—');
    assert.equal(await page.locator('th[data-col="density"] .th-label').innerText(), '密度 (g/mL)');
    assert.equal(await cell('r2', 'density').locator('.cell-unit').innerText(), 'g/mL');
    assert.equal(await cell('r2', 'density').locator('[data-density-status]').innerText(), '未提供密度');
    await input('r2', 'density').fill('0.8'); await q('r2', 'dose', '262.50', '微升');
    assert.equal(await cell('r2', 'density').locator('[data-density-status]').innerText(), '手动输入 · 未核验');
    assert.equal(await input('r2', 'density').inputValue(), '0.8');
    await input('r2', 'density').fill('bad'); assert.equal(await cell('r2', 'density').locator('[data-density-status]').innerText(), '密度数值无效'); await q('r2', 'dose', '—');
    await input('r2', 'density').fill(''); assert.equal(await cell('r2', 'density').locator('[data-density-status]').innerText(), '未提供密度'); await q('r2', 'dose', '—');
    await input('r2', 'density').fill('0.8'); checks.push('density unit separated and missing/manual/invalid status updates live');
    checks.push('missing and manual density + volume mode');
    await input('r2', 'temp').count().then(async count => { if (count) { await input('r2', 'temp').fill('35'); await q('r2', 'dose', '262.50'); } });
    await input('r2', 'density').fill('0'); await q('r2', 'dose', '—'); await input('r2', 'density').fill('0.8');
    await page.locator('[data-purity-kind="r2"]').selectOption('hplc-area-percent'); await q('r2', 'dose', '131.25', '微升');
    const nonMass = cell('r2', 'dose').locator('[data-purity-assumption="non-mass-indicator"]');
    assert.match(await nonMass.getAttribute('title'), /不能作为质量纯度依据/);
    await page.locator('[data-purity-kind="r2"]').selectOption('mass-percent'); await q('r2', 'dose', '262.50');
    assert.equal(await nonMass.count(), 0); checks.push('HPLC estimate and explicit mass correction');
    for (const invalidMw of ['', '0', '-1']) {
      await input('r2', 'mw').fill(invalidMw); await q('r2', 'mmol', '0.525'); await q('r2', 'dose', '—');
    }
    await input('r2', 'mw').fill('200'); await q('r2', 'dose', '262.50');
    checks.push('target missing zero negative MW preserves mmol and rejects volume');
    await input('r2', 'mw').fill('bad'); await q('r2', 'dose', '—'); await page.locator('#preset-select').selectOption('standard'); assert.equal(await input('r2', 'mw').inputValue(), 'bad'); await page.locator('#preset-select').selectOption('solution'); await input('r2', 'mw').fill('200'); await q('r2', 'dose', '262.50');
    for (const invalidEq of ['0', '', '-1']) {
      await input('r1', 'eq').fill(invalidEq); await q('r1', 'mmol', '0.500'); await q('r2', 'mmol', '—'); await q('r2', 'dose', '—');
      assert.match(await page.locator('tr[data-row="r1"]').getAttribute('title'), /baseEquivalents/);
    }
    await input('r1', 'eq').fill('1'); await q('r2', 'dose', '262.50');
    checks.push('invalid base eq preserves actual base mmol and blocks relative outputs'); checks.push('invalid inputs clear stale outputs');
    await input('r1', 'actual').fill('62.5'); await q('r1', 'mmol', '0.250'); await q('r2', 'dose', '131.25'); await input('r1', 'actual').fill('125');
    // 布局不影响数据或结果。
    await page.locator('#btn-columns').click(); await page.locator('[data-column="density"]').uncheck(); await q('r2', 'dose', '262.50');
    await page.locator('[data-column="density"]').check(); assert.equal(await input('r2', 'density').inputValue(), '0.8');
    await page.keyboard.press('Escape'); checks.push('column visibility preserves data');
    const order = () => page.locator('th[data-col]').evaluateAll(els => els.map(e => e.dataset.col));
    const before = await order(); await page.locator('[data-grip="eq"]').focus(); await page.keyboard.press('Alt+ArrowRight'); assert.notDeepEqual(await order(), before); checks.push('keyboard column reorder');
    const eq = await page.locator('[data-grip="eq"]').boundingBox(), mw = await page.locator('th[data-col="mw"]').boundingBox();
    const oldOrder = await order();
    await page.mouse.move(eq.x + eq.width / 2, eq.y + eq.height / 2); await page.mouse.down();
    await page.mouse.move(mw.x + 3, mw.y + mw.height / 2, { steps: 12 }); await page.mouse.up();
    assert.notDeepEqual(await order(), oldOrder); checks.push('pointer column reorder');
    const th = page.locator('th[data-col="eq"]'); const box = await th.boundingBox();
    const resize = await page.locator('[data-resizer="eq"]').boundingBox();
    await page.mouse.move(resize.x + resize.width / 2, resize.y + resize.height / 2); await page.mouse.down(); await page.mouse.move(resize.x + resize.width / 2 + 45, resize.y + resize.height / 2); await page.mouse.up();
    assert.ok((await th.boundingBox()).width > box.width + 20); await page.locator('[data-resizer="eq"]').dblclick(); checks.push('column resize');
    await page.locator('[data-action="set-baseline"][data-row="r2"]').click(); await q('r1', 'dose', '—');
    await input('r2', 'actual').fill('125'); await q('r2', 'mmol', '0.250'); assert.match(await page.locator('tr[data-row="r1"]').getAttribute('title'), /实际有效量：0.500 毫摩尔/);
    await page.locator('[data-action="toggle-mode"][data-row="r2"]').click(); assert.equal(await input('r2', 'actual').inputValue(), '');
    await page.locator('[data-action="toggle-mode"][data-row="r2"]').click(); assert.equal(await input('r2', 'actual').inputValue(), '125'); checks.push('explicit base selection + mode preserves actual records');
    // 真实点击顶部/底部入口，检查完整记录与原位置；不创建多步撤销历史。
    await input('r3', 'eq').fill('1.10'); await input('r3', 'mw').fill('101.19'); await input('r3', 'purity').fill('99'); await input('r3', 'density').fill('0.7260');
    const snapshot = () => page.evaluate(async () => {
      const { state } = await import('/src/ui/model.ts'); return { rows: state.rows, baseReagentId: state.baseReagentId };
    });
    const beforeDelete = await snapshot();
    await page.locator('[data-action="delete-row"][data-row="r3"]').click();
    assert.equal(await page.locator('tr[data-row="r3"]').count(), 0); assert.equal(await topUndo.isEnabled(), true);
    assert.match(await page.locator('#message').innerText(), /已删除/);
    await topUndo.click(); assert.deepEqual(await snapshot(), beforeDelete); assert.equal(await topUndo.isDisabled(), true);
    assert.equal(await input('r3', 'eq').inputValue(), '1.10'); assert.equal(await input('r3', 'density').inputValue(), '0.7260');
    assert.match(await page.locator('#message').innerText(), /已恢复/);
    checks.push('top undo restores full row raw values mode and original position');
    const beforeBaseDelete = await snapshot();
    await page.locator('[data-action="delete-row"][data-row="r2"]').click(); await q('r1', 'mmol', '—');
    await topUndo.click(); assert.deepEqual(await snapshot(), beforeBaseDelete); await q('r2', 'mmol', '0.250');
    assert.equal(await topUndo.isDisabled(), true); checks.push('unified undo and baseline restoration retained');
    // 浏览器上下文为本测试独有。仅从测试脚本为真实只读侧栏播种两条合成库存。
    await page.evaluate(async () => {
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { compound, bottle } = await import('/tests/storage/inventory-fixtures.ts');
      const addCompounds = ['A', 'B'].map((letter, index) => {
        const fixture = compound(`search-${letter}`);
        return { ...fixture, preferredName: `合成检索试剂 ${letter}`,
          averageMolarMass: { kind: 'average', unit: 'g/mol', value: index === 0 ? 200 : 98.08 },
          dataSources: [{ ...fixture.dataSources[0], fields: ['preferredName', 'averageMolarMass'] }] };
      });
      const addItems = addCompounds.map((entry, index) => {
        const fixture = bottle(`search-bottle-${index}`, entry.compoundId);
        return index === 0 ? fixture : { ...fixture,
          purity: { kind: 'hplc-area-percent', unit: 'percent', value: 98, method: null },
          dataSources: [{ ...fixture.dataSources[0], fields: [...fixture.dataSources[0].fields, 'purity'] }] };
      });
      await createInventoryRepository(indexedDB).writeInventory({ expectedInventoryRevision: 0, addCompounds, addItems });
    });
    await page.locator('#inventory-single-mode').click();
    await page.locator('[data-action="refresh-search"]').click();
    await page.locator('#search-input').fill('检索试剂 B');
    await page.getByRole('button', { name: '把 合成检索试剂 B 加入投料表格' }).click();
    assert.equal(await input('r6', 'name').inputValue(), '合成检索试剂 B');
    assert.equal(await input('r6', 'mw').inputValue(), '98.08');
    assert.equal(await page.locator('[data-purity-kind="r6"]').inputValue(), 'hplc-area-percent');
    await q('r6', 'mmol', '0.238'); // 当前基准为 0.25 mmol / 1.05 eq。
    await q('r6', 'dose', '23.35', '毫克');
    assert.equal(await cell('r6', 'dose').locator('[data-purity-assumption="non-mass-indicator"]').count(), 1);
    await page.locator('[data-purity-kind="r6"]').selectOption('unknown'); await q('r6', 'dose', '—');
    await page.locator('[data-purity-kind="r6"]').selectOption('mass-percent'); await q('r6', 'dose', '23.83');
    checks.push('filtered inventory search adds the selected bottle and preserves purity semantics');
    // 原型尚无库存密度选择面板：经公开模型接线模拟正式库存选择，检查真实DOM不能绕过TASK-012。
    await page.evaluate(async () => {
      const { updateRow } = await import('/src/ui/model.ts');
      const context = {
        compounds: [{ compoundId: 'fixture-c', preferredName: 'fixture', aliases: [], chemicalForm: { saltForm: null, hydrationState: null }, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture', fields: ['preferredName'] }] }],
        items: [{ inventoryItemId: 'fixture-bottle', compoundId: 'fixture-c', laboratoryId: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture', fields: ['inventoryItemId', 'compoundId'] }] }],
        references: [{ id: 'fixture-d', compoundId: 'fixture-c', value: 0.8, unit: 'g/mL', referenceTemperatureC: null, compositionCondition: 'fixture mixture composition', applicableTemperatureRangeC: null, notes: null, verificationStatus: 'user-input', dataSources: [{ sourceId: 's', kind: 'user-input', reference: 'fixture', fields: ['value', 'compositionCondition'] }] }],
      };
      updateRow('r6', { mode: 'volume', density: 999, inventoryItemId: 'fixture-bottle', densitySelection: { kind: 'inventory', binding: { inventoryItemId: 'fixture-bottle', referenceIds: ['fixture-d'], bottleDensity: null }, context, request: { kind: 'none' } } });
    });
    await q('r6', 'dose', '—'); assert.equal(await input('r6', 'density').isDisabled(), true);
    for (const compositionReview of ['mismatch', 'compatible']) {
      await page.evaluate(async review => {
        const { updateRow, state } = await import('/src/ui/model.ts');
        const selected = state.rows.find(r => r.id === 'r6').densitySelection;
        updateRow('r6', { densitySelection: { ...selected, request: { kind: 'reference', referenceId: 'fixture-d', confirmation: { compositionReview: review, evidence: 'fixture actual composition review', acceptUncorrectedReference: true, conflictReason: null } } } });
      }, compositionReview);
      await q('r6', 'dose', compositionReview === 'mismatch' ? '—' : '29.79', compositionReview === 'mismatch' ? undefined : '微升');
    }
    assert.equal(await input('r6', 'density').inputValue(), '0.8');
    assert.equal(await cell('r6', 'density').locator('[data-density-status]').innerText(), '通用参考 · fixture · 用户录入 · 未核验');
    checks.push('inventory density displays actual resolved value source and verification status');
    await input('r6', 'name').fill('fixture changed identity'); await q('r6', 'dose', '—');
    checks.push('inventory resolver selection/mismatch/confirmation and identity invalidation in browser');
    await page.locator('#preset-select').selectOption('standard'); await page.locator('#auto-unit').uncheck();
    assert.equal(await page.locator('th[data-col]').count(), 5); checks.push('presets and fixed display units');
    fs.mkdirSync('test-results/int-001', { recursive: true });
    for (const [width, height] of [[1366, 768], [1920, 1080], [2560, 1440]]) {
      await page.setViewportSize({ width, height });
      const topbarBox = await page.locator('.topbar').boundingBox();
      assert.ok(topbarBox && topbarBox.x >= 0 && topbarBox.x + topbarBox.width <= width + 1);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
    }
    assert.deepEqual(errors, []);
    fs.writeFileSync('test-results/int-001/report.json', JSON.stringify({ passed: checks, browser: await browser.version(), errors }, null, 2));
    console.log(JSON.stringify({ passed: checks, browser: await browser.version(), errors }, null, 2));
  } finally { await browser.close(); if (server) await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
