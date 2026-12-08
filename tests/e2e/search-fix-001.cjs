/* 隔离合成库；通知顺序、监视器与快照 Promise 均可控，无时间碰撞依赖。 */
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
let pw;
try { pw = require(process.env.LABSTOICH_PLAYWRIGHT_MODULE || 'playwright'); }
catch { pw = require(path.join(process.env.APPDATA, 'npm/node_modules/@playwright/cli/node_modules/playwright')); }
const out = 'test-results/search-fix-001';
const eventName = 'labstoich:inventory-changed:labstoich-import-ui-test-v2';

async function instrument(page) {
  await page.addInitScript(() => {
    const schedule = window.setInterval.bind(window);
    window.auditRevisions = 0;
    window.auditReads = [];
    window.auditPending = 0;
    window.addEventListener('labstoich:inventory-changed:labstoich-import-ui-test-v2', event => {
      window.auditRevisions++;
      window.auditLastNotification = event.detail;
    });
    window.setInterval = (callback, wait, ...args) => {
      if (wait !== 1500) return schedule(callback, wait, ...args);
      window.releaseAuditMonitor = () => callback(...args);
      return schedule(() => {}, wait);
    };
    window.auditRead = async (kind, read) => {
      window.auditPending++;
      const caller = new Error().stack ?? '';
      try {
        const value = await read();
        window.auditReads.push({ kind, revision: kind === 'snapshot' ? value.inventoryRevision : value,
          source: 'InventoryRepository', ids: kind === 'snapshot' ? value.items.map(item => item.inventoryItemId) : undefined });
        if (kind === 'snapshot' && window.auditHold && caller.includes('reaction-locator')) {
          window.auditHold = false;
          window.auditHeld = { revision: value.inventoryRevision, ids: value.items.map(item => item.inventoryItemId) };
          await new Promise(resolve => { window.releaseAuditSnapshot = resolve; });
        }
        return value;
      } finally { window.auditPending--; }
    };
  });
  await page.route('**/src/ui/import/access.ts', async route => {
    const response = await route.fetch();
    let body = await response.text();
    for (const [key, method] of [['getSnapshot', 'snapshot'], ['getInventoryRevision', 'revision']]) {
      const pattern = new RegExp(`${key}: repository\\.${key}(?=,)`);
      assert.match(body, pattern);
      body = body.replace(pattern, `${key}: () => window.auditRead('${method}', repository.${key})`);
    }
    await route.fulfill({ response, body });
  });
}

async function settle(page, revision) {
  await page.waitForFunction(revision => window.auditPending === 0
    && document.querySelector('#locator-results')?.dataset.inventoryRevision === String(revision), revision);
}
async function view(page) {
  return page.evaluate(() => ({
    revision: Number(document.querySelector('#locator-results').dataset.inventoryRevision),
    notification: window.auditLastNotification,
    filter: document.querySelector('#locator-filter').value,
    rows: document.querySelector('#locator-row-pages span').textContent,
    bottles: document.querySelector('[data-location-row="0"] .locator-pager span')?.textContent ?? null,
    renderedBottles: document.querySelectorAll('[data-location-row="0"] .locator-bottle').length,
    status: document.querySelector('#locator-status').textContent,
    mode: document.querySelector('#inventory-batch-mode').getAttribute('aria-pressed'),
    resultSource: 'InventoryRepository.getSnapshot -> createReactionLocator -> locator-results',
  }));
}
async function notify(page, revision) {
  await page.evaluate(({ eventName, revision }) => window.dispatchEvent(new CustomEvent(eventName, { detail: revision })), { eventName, revision });
}
async function write(page, count, announce = true) {
  return page.evaluate(async ({ count, announce }) => {
    const { isolatedInventoryWritesAllowed, workbenchDatabaseName } = await import('/src/ui/import/access.ts');
    if (!isolatedInventoryWritesAllowed()) throw Error('仅允许隔离合成库存');
    const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
    const { bottle } = await import('/tests/storage/inventory-fixtures.ts');
    const { announceInventoryChange } = await import('/src/ui/inventory-events.ts');
    const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
    const before = await repo.getInventoryRevision();
    const result = await repo.writeInventory({ expectedInventoryRevision: before, addItems: Array.from({ length: count }, (_, i) => ({
      ...bottle(`race-synthetic-${before}-${i}`, null, i % 2 ? '合成库位 B' : '合成库位 A'),
      originalImportName: '合成分页样本',
    })) });
    const revision = await repo.getInventoryRevision();
    if (announce) announceInventoryChange(workbenchDatabaseName(), revision);
    return { revision, result };
  }, { count, announce });
}
async function query(page, revision) {
  await page.locator('#btn-query-locations').click();
  await settle(page, revision);
}
async function hold(page) {
  await page.evaluate(() => { window.auditHold = true; delete window.auditHeld; delete window.releaseAuditSnapshot; });
  await page.locator('#btn-query-locations').click();
  await page.waitForFunction(() => window.auditHeld && window.releaseAuditSnapshot);
}
async function release(page) {
  await page.evaluate(() => window.releaseAuditSnapshot());
}

async function clickSearchIcon(button) {
  await button.evaluate(element => {
    window.auditSearchIconHit = false;
    element.addEventListener('click', event => {
      window.auditSearchIconHit = event.isTrusted && event.target instanceof SVGElement
        && event.target.closest('button') === element;
    }, { once: true });
  });
  await button.locator('svg').click();
  assert.equal(await button.page().evaluate(() => window.auditSearchIconHit), true, '真实点击应命中按钮内的 SVG');
}

async function run(browser, url, channel) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const page = await context.newPage();
  const errors = [], external = [], checks = [], records = [];
  context.on('page', p => p.on('pageerror', error => errors.push(String(error))));
  page.on('pageerror', error => errors.push(String(error)));
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === url) return route.continue();
    external.push(route.request().url()); return route.abort();
  });
  await instrument(page);
  const filter = page.locator('#locator-filter');
  const nextBottles = () => page.locator('[data-location-row="0"]').getByRole('button', { name: '下一组瓶' });
  try {
    await page.goto(url);
    await page.waitForFunction(() => window.auditRevisions === 1 && window.releaseAuditMonitor && window.auditPending === 0);
    await write(page, 8, false);
    await page.evaluate(async () => {
      const { state, updateRow } = await import('/src/ui/model.ts');
      updateRow(state.rows[0].id, { name: '合成分页样本', cas: '' });
    });
    await query(page, 1);
    await filter.selectOption('multiple');
    await nextBottles().click();
    const before = await view(page);
    assert.equal(before.renderedBottles, 2);
    assert.equal(before.filter, 'multiple');
    // 与 INT-MERGE-001 完全相同的真实迟到轮询，保留原第二页/筛选断言。
    await page.evaluate(() => window.releaseAuditMonitor());
    await page.waitForFunction(() => window.auditRevisions === 2 && window.auditPending === 0);
    await settle(page, 1);
    const after = await view(page);
    assert.equal(after.renderedBottles, 2);
    assert.equal(after.filter, 'multiple');
    assert.equal(after.status, before.status);
    records.push({ case: 'original-audit-delayed-poll', before, after });
    for (const revision of [0, 1, 0, 1, ...Array(20).fill(1)]) await notify(page, revision);
    assert.equal((await view(page)).bottles, before.bottles);
    assert.equal((await view(page)).filter, 'multiple');
    checks.push('第二页旧/重复通知、筛选下旧/重复通知、连续重复及乱序通知');
    await filter.selectOption('all');
    await page.locator('[data-location-row="0"]').getByRole('button', { name: '上一组瓶' }).click();
    await notify(page, 0); await notify(page, 1);
    assert.equal((await view(page)).renderedBottles, 6);
    await filter.selectOption('multiple'); await nextBottles().click();
    const other = await context.newPage(); await other.goto(url);
    await write(other, 1);
    await settle(page, 2);
    const updated = await view(page);
    assert.equal(updated.filter, 'multiple'); assert.equal(updated.renderedBottles, 3);
    assert.equal(updated.bottles, '7–9 / 9');
    await notify(page, 0); await notify(page, 1); await notify(page, 2);
    assert.equal((await view(page)).bottles, updated.bottles);
    records.push({ case: 'cross-tab-new-revision', before: after, after: updated });
    checks.push('第一页无筛选通知、真实跨标签提交、新修订仍有第二页保持、新旧通知乱序');

    // 先清空缓存的旧快照在屏障中等待，第二次查询已完成后才放行。
    await page.evaluate(async () => {
      const { state, updateRow } = await import('/src/ui/model.ts');
      updateRow(state.rows[0].id, { name: '合成旧搜索', cas: '' });
    });
    await write(other, 1, false);
    await hold(page);
    await page.evaluate(async () => {
      const { state, updateRow } = await import('/src/ui/model.ts');
      updateRow(state.rows[0].id, { name: '合成分页样本', cas: '' });
    });
    await page.locator('#btn-query-locations').click();
    await page.waitForFunction(() => document.querySelector('#locator-results')?.dataset.inventoryRevision === '3');
    await release(page); await settle(page, 3);
    assert.match(await page.locator('[data-location-row="0"] h3').innerText(), /合成分页样本/);
    assert.match((await view(page)).status, /找到 1 行/);
    checks.push('旧查询晚于新查询完成、用户主动改变条件，主动新查询回第一页');
    assert.equal((await view(page)).renderedBottles, 6);

    await write(other, 1, false); await hold(page);
    await page.locator('[data-locator-action="cancel"]').click(); await release(page);
    await page.waitForFunction(() => window.auditPending === 0);
    assert.match(await page.locator('#locator-status').innerText(), /已取消/);
    assert.equal(await page.locator('.locator-bottle').count(), 0);
    await notify(page, 4);
    assert.equal(await page.locator('.locator-bottle').count(), 0);
    checks.push('查询取消后旧结果和通知均不能重新显示');
    await query(page, 4);
    await filter.selectOption('missing');
    assert.equal(await page.locator('[data-location-row]').count(), 4);
    await filter.selectOption('all');
    assert.equal(await page.locator('[data-location-row]').count(), 5);
    await page.evaluate(async () => {
      const { state, updateRow } = await import('/src/ui/model.ts');
      for (const row of state.rows) updateRow(row.id, { name: '合成完全无结果', cas: '' });
    });
    await query(page, 4); await filter.selectOption('multiple');
    assert.match(await page.locator('#locator-results').innerText(), /此筛选下没有试剂行/);
    await notify(page, 4);
    assert.equal(await filter.inputValue(), 'multiple');
    checks.push('主动清除筛选与无结果状态');

    // 批量反应行页码也必须保留，筛选结果页数减少时钳制到最后有效页。
    await page.evaluate(async () => {
      const { state, updateRow, addRow } = await import('/src/ui/model.ts');
      for (const row of state.rows) updateRow(row.id, { name: '合成分页样本', cas: '' });
      while (state.rows.length < 21) addRow({ name: '合成分页样本', cas: '' });
    });
    await query(page, 4); await filter.selectOption('missing');
    await filter.selectOption('all');
    await page.locator('[data-locator-action="next"]').click();
    assert.equal((await view(page)).rows, '2 / 3');
    await write(other, 40); await settle(page, 5);
    assert.equal((await view(page)).rows, '2 / 3');
    await filter.selectOption('missing');
    assert.match(await page.locator('#locator-results').innerText(), /此筛选下没有试剂行/);
    await filter.selectOption('all');
    checks.push('批量反应行第二页被动刷新保持、主动筛选回第一页');

    // 单项查询的关键词、模式及第二页在同修订和新修订保持。
    await page.locator('#inventory-single-mode').click();
    const refresh = page.getByRole('button', { name: '重新读取库存', exact: true });
    const singlePager = page.locator('[data-search-pager]');
    const previous = singlePager.getByRole('button', { name: '上一页', exact: true });
    const next = singlePager.getByRole('button', { name: '下一页', exact: true });
    const singlePage = singlePager.locator('span');
    const refreshAndCheck = async activate => {
      await page.waitForFunction(() => window.auditPending === 0);
      const snapshots = await page.evaluate(() => window.auditReads.filter(read => read.kind === 'snapshot').length);
      await activate();
      await page.waitForFunction(snapshots => window.auditPending === 0
        && window.auditReads.filter(read => read.kind === 'snapshot').length > snapshots
        && document.querySelector('#search-results')?.dataset.inventoryRevision === '5', snapshots, { timeout: 5000 });
    };
    await refreshAndCheck(() => clickSearchIcon(refresh));
    await refreshAndCheck(() => refresh.press('Enter'));
    await page.locator('#search-input').fill('合成分页样本');
    await clickSearchIcon(next);
    assert.equal(await singlePage.innerText(), '2 / 2');
    await clickSearchIcon(previous);
    assert.equal(await singlePage.innerText(), '1 / 2');
    await next.press('Enter');
    assert.equal(await singlePage.innerText(), '2 / 2');
    await previous.press('Space');
    assert.equal(await singlePage.innerText(), '1 / 2');
    await next.press('Space');
    assert.equal(await singlePage.innerText(), '2 / 2');
    checks.push('指针真实命中 SVG 时上一页、下一页和刷新有效，原生键盘操作通过');
    await notify(page, 5); await notify(page, 4);
    assert.equal(await page.locator('[data-search-pager] span').innerText(), '2 / 2');
    await write(other, 1);
    await page.waitForFunction(() => document.querySelector('#search-results').dataset.inventoryRevision === '6');
    assert.equal(await page.locator('[data-search-pager] span').innerText(), '2 / 2');
    assert.equal(await page.locator('#search-input').inputValue(), '合成分页样本');
    assert.equal(await page.locator('#inventory-single-mode').getAttribute('aria-pressed'), 'true');
    await page.locator('#search-input').fill('合成无匹配');
    assert.match(await page.locator('#search-results').innerText(), /未找到匹配|没有匹配/);
    await page.locator('#search-input').fill('');
    assert.equal(await page.locator('[data-search-pager] span').innerText(), '1 / 2');
    checks.push('单项检索关键词、模式、页码保持，主动关键词和清除重置页码');

    await page.locator('#inventory-batch-mode').click(); await settle(page, 6);
    for (const size of [[1366, 768], [1920, 1080], [2560, 1440]]) {
      await page.setViewportSize({ width: size[0], height: size[1] });
      await page.screenshot({ path: `${out}/${channel}-${size.join('x')}.png`, fullPage: true });
      assert.equal(await page.locator('#locator-filter').isVisible(), true);
      assert.equal(await page.locator('#inventory-batch-mode').getAttribute('aria-pressed'), 'true');
    }
    const reads = await page.evaluate(() => window.auditReads);
    assert.equal(reads.every(read => read.source === 'InventoryRepository'), true);
    assert.deepEqual(errors, []); assert.deepEqual(external, []);
    return { browser: browser.version(), checks, records, reads, errors, external };
  } finally { await context.close(); }
}

async function backupRace(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, acceptDownloads: true });
  const owner = await context.newPage();
  const errors = [], records = [];
  context.on('page', p => p.on('pageerror', error => errors.push(String(error))));
  async function restore(raw) {
    await owner.locator('#backup-file').setInputFiles({ name: 'synthetic-five.json', mimeType: 'application/json', buffer: Buffer.from(raw) });
    await owner.locator('#backup-preview').waitFor();
    await owner.locator('#backup-ack').check();
    await owner.locator('#backup-confirm').click();
    await owner.locator('#backup-preview').waitFor({ state: 'hidden' });
  }
  try {
    await owner.goto(url);
    await owner.waitForFunction(() => !document.querySelector('.app-shell').inert);
    await owner.evaluate(async () => {
      const { openImportAccess, workbenchDatabaseName } = await import('/src/ui/import/access.ts');
      if (!openImportAccess().canWrite) throw Error('仅允许合成隔离库');
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { batchPlan } = await import('/tests/storage/inventory-fixtures.ts');
      const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
      for (let i = 0; i < 5; i++) {
        const plan = batchPlan('race' + i, i);
        await repo.writeInventory({ ...plan, addItems: plan.addItems.map(item => ({ ...item,
          location: { rawText: i % 2 ? '合成位置 B' : '合成位置 A', room: null, storage: null } })) });
      }
    });
    await owner.locator('#reaction-name').fill('合成恢复竞态');
    await owner.waitForFunction(() => document.querySelector('#save-status')?.dataset.state === 'saved');
    await owner.locator('#toolbox-menu > summary').click();
    const downloading = owner.waitForEvent('download');
    await owner.locator('#btn-backup-full-export').click();
    const raw = await fs.readFile(await (await downloading).path(), 'utf8');
    assert.equal(JSON.parse(raw).data.inventory.items.length, 5);
    const reader = await context.newPage(); await instrument(reader); await reader.goto(url);
    await reader.waitForFunction(() => window.auditPending === 0 && window.auditRevisions === 1);
    async function identities() {
      await reader.evaluate(async () => {
        const { state, updateRow } = await import('/src/ui/model.ts');
        updateRow(state.rows[0].id, { name: '合成化合物', cas: '' });
        updateRow(state.rows[1].id, { name: '合成第六瓶', cas: '' });
      });
    }
    await identities(); await query(reader, 5);
    await owner.evaluate(async () => {
      const { workbenchDatabaseName } = await import('/src/ui/import/access.ts');
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { bottle } = await import('/tests/storage/inventory-fixtures.ts');
      const { announceInventoryChange } = await import('/src/ui/inventory-events.ts');
      const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
      await repo.writeInventory({ expectedInventoryRevision: 5, addItems: [{ ...bottle('synthetic-sixth', null, '合成位置 C'), originalImportName: '合成第六瓶' }] });
      announceInventoryChange(workbenchDatabaseName(), 6);
    });
    await settle(reader, 6);
    assert.equal(await reader.locator('[data-location-row="1"] .locator-bottle').count(), 1);
    // 新页面重建索引，先捕获六瓶快照，再让完整恢复和新查询先完成。
    await reader.reload();
    await reader.waitForFunction(() => window.auditPending === 0 && window.auditRevisions === 1);
    await identities(); await hold(reader);
    assert.equal((await reader.evaluate(() => window.auditHeld)).ids.length, 6);
    const previewer = await context.newPage(); await previewer.goto(url);
    await previewer.locator('#toolbox-menu > summary').click();
    await previewer.locator('#btn-import').click();
    const wizard = previewer.locator('#import-root [role=dialog]');
    await wizard.locator('#wizard-file').setInputFiles({ name: 'synthetic-preview.csv', mimeType: 'text/csv', buffer: Buffer.from('名称,瓶号\n合成待导入,0100') });
    await wizard.getByText(/解析完成/).waitFor();
    for (let i = 0; i < 3; i++) await wizard.locator('[data-action="next"]').click();
    await wizard.locator('.preview-row').waitFor();
    await restore(raw);
    await reader.locator('#btn-query-locations').click();
    // 旧快照仍被屏障挂起，此处只等待新结果提交，随后才释放旧 Promise。
    await reader.waitForFunction(() => document.querySelector('#locator-results')?.dataset.inventoryRevision === '7');
    await release(reader); await settle(reader, 7);
    assert.equal(await reader.locator('[data-location-row="1"] .locator-bottle').count(), 0);
    assert.equal(await reader.locator('[data-location-row="0"] .locator-bottle').count(), 5);
    const locations = await reader.locator('[data-location-row="0"] [data-recorded-location]').allTextContents();
    assert.deepEqual(new Set(locations), new Set(['合成位置 A', '合成位置 B']));
    await reader.locator('[data-location-row="0"] summary').first().click();
    await reader.getByText(/合成测试\.xlsx.*合成表.*第 5 行/).first().waitFor();
    await previewer.waitForFunction(() => document.querySelector('#import-root').textContent.includes('旧预览和本次人工决定已失效'));
    const archive = await owner.evaluate(async () => {
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { workbenchDatabaseName } = await import('/src/ui/import/access.ts');
      return createInventoryRepository(indexedDB, workbenchDatabaseName()).readInventoryArchive();
    });
    assert.equal(archive.items.length, 5); assert.equal(archive.items.some(item => item.inventoryItemId === 'synthetic-sixth'), false);
    await notify(reader, 6); await notify(reader, 5); await notify(reader, 7);
    records.push({ case: 'five-six-five-old-snapshot', after: await view(reader), inventoryCount: archive.items.length,
      ids: archive.items.map(item => item.inventoryItemId), locations, source: 'InventoryRepository.readInventoryArchive' });
    // 13 个候选翻到第三页，恢复为 5 瓶后钳制页码，同时保留 multiple。
    await owner.evaluate(async () => {
      const { createInventoryRepository } = await import('/src/storage/inventory-repository.ts');
      const { workbenchDatabaseName } = await import('/src/ui/import/access.ts');
      const { bottle } = await import('/tests/storage/inventory-fixtures.ts');
      const { announceInventoryChange } = await import('/src/ui/inventory-events.ts');
      const repo = createInventoryRepository(indexedDB, workbenchDatabaseName());
      await repo.writeInventory({ expectedInventoryRevision: 7, addItems: Array.from({ length: 8 }, (_, i) => ({
        ...bottle('synthetic-extra-' + i, null, '合成新增位置'), originalImportName: '合成化合物',
      })) });
      announceInventoryChange(workbenchDatabaseName(), 8);
    });
    await settle(reader, 8);
    await reader.locator('#locator-filter').selectOption('multiple');
    for (let i = 0; i < 2; i++) await reader.locator('[data-location-row="0"]').getByRole('button', { name: '下一组瓶' }).click();
    const before = await view(reader);
    assert.equal(before.bottles, '13–13 / 13');
    await restore(raw); await settle(reader, 9);
    const after = await view(reader);
    assert.equal(after.filter, 'multiple'); assert.equal(after.renderedBottles, 5);
    assert.equal(after.bottles, null);
    records.push({ case: 'restore-clamps-candidate-page', before, after });
    // 被动查询正在读取修订 10，恢复提交修订 11；不另开查询，验证提交前重验循环。
    await reader.evaluate(() => { window.auditHold = true; delete window.auditHeld; });
    await write(owner, 1);
    await reader.waitForFunction(() => window.auditHeld?.revision === 10);
    await restore(raw); await release(reader); await settle(reader, 11);
    assert.equal(await reader.locator('[data-location-row="0"] .locator-bottle').count(), 5);
    assert.equal(await reader.locator('#locator-filter').inputValue(), 'multiple');
    records.push({ case: 'revision-changes-inside-query', after: await view(reader) });
    // 原来 12 个未找到行有两页；新库存匹配其中 11 行后只剩一个，页码钳制到第一页。
    await reader.evaluate(async () => {
      const { state, updateRow, addRow } = await import('/src/ui/model.ts');
      while (state.rows.length < 21) addRow({ name: '合成分页样本', cas: '' });
      state.rows.forEach((row, i) => updateRow(row.id, { name: i < 9 ? '合成化合物' : i === 9 ? '合成永不匹配' : '合成分页样本', cas: '' }));
    });
    await query(reader, 11); await reader.locator('#locator-filter').selectOption('missing');
    await reader.locator('[data-locator-action="next"]').click();
    assert.equal((await view(reader)).rows, '2 / 2');
    await write(owner, 1); await settle(reader, 12);
    assert.equal((await view(reader)).rows, '1 / 1');
    assert.equal(await reader.locator('#locator-filter').inputValue(), 'missing');
    assert.equal(await reader.locator('[data-location-row]').count(), 1);
    records.push({ case: 'filtered-row-page-clamped', after: await view(reader) });
    assert.deepEqual(errors, []);
    return { checks: ['五瓶→六瓶→五瓶、旧快照不能覆盖恢复后的查询、同名多瓶多位置、Excel 来源、导入预览失效',
      '完整恢复清除来源 DOM、候选页码缩减钳制、筛选保持、恢复后旧/重复通知无副作用',
      '查询期间再次恢复触发修订重验、过滤后反应行页数减少钳制到最后有效页'], records };
  } finally { await context.close(); }
}

(async () => {
  await fs.mkdir(out, { recursive: true });
  const vite = await import('vite');
  const server = await vite.createServer({ mode: 'import-ui-test', server: { host: '127.0.0.1', port: 0, strictPort: true } });
  await server.listen();
  try {
    for (const channel of process.argv.slice(2).length ? process.argv.slice(2) : ['chrome', 'msedge']) {
      const browser = await pw.chromium.launch({ channel, headless: true });
      try {
        const report = await run(browser, 'http://127.0.0.1:' + server.httpServer.address().port, channel);
        report.backup = await backupRace(browser, 'http://127.0.0.1:' + server.httpServer.address().port);
        await fs.writeFile(`${out}/${channel}.json`, JSON.stringify(report, null, 2));
        console.log(JSON.stringify({ channel, browser: report.browser, checks: report.checks }));
      } finally { await browser.close(); }
    }
  } finally { await server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
