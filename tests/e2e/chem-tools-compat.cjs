/* 使用生产构建、新浏览器上下文和合成数据。第一参数为 v1.3 生产构建目录。 */
const assert = require('node:assert/strict');
const { readdir, readFile, stat, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { playwright, saved } = require('./inventory-management.cjs');
const { origin, choose, download, navigate, isolatedContext, processServer } = require('./inventory-release.cjs');

const oldDir = process.argv[2] ?? 'test-results/chemtools-baseline';
const v7Path = process.argv[3];
const candidateExe = process.argv[4];
const resultDir = 'test-results/chemtools-v1.4';

async function staticBytes(dir) {
  const paths = await readdir(dir, { recursive: true, withFileTypes: true });
  const sizes = await Promise.all(paths.filter(entry => entry.isFile()).map(entry => stat(path.join(entry.parentPath, entry.name))));
  return sizes.reduce((n, entry) => n + entry.size, 0);
}

async function chooseAndRestore(page, backup) {
  await choose(page, backup);
  await page.locator('#backup-ack').check();
  await page.locator('#backup-confirm').click();
  await page.locator('#backup-preview').waitFor({ state: 'hidden' });
  await page.locator('#backup-status').filter({ hasText: '恢复成功' }).waitFor();
}

async function createLegacySnapshot(context) {
  const page = await context.newPage();
  await navigate(page); await saved(page);
  await page.locator('#reaction-name').fill('合成 v1.3 反应');
  await page.locator('input[data-row=r1][data-field=actual]').fill('140');
  await saved(page);
  const panel = page.locator('#project-panel');
  await panel.getByRole('button', { name: '新建反应', exact: true }).click();
  await saved(page);
  await page.locator('#reaction-name').fill('合成 v1.3 第二反应');
  await saved(page);
  const backup = await download(page);
  assert.equal(JSON.parse(backup).formatVersion, 5);
  await page.close();
  return backup;
}

async function measure(browser) {
  const samples = [];
  for (let trial = 0; trial < 7; trial++) {
    const context = await isolatedContext(browser);
    try {
      const page = await context.newPage();
      await page.goto(origin, { waitUntil: 'commit' });
      await saved(page);
      const sample = await page.evaluate(() => ({
        readyMs: performance.now(),
        initialJsBytes: performance.getEntriesByType('resource').filter(item => item.name.endsWith('.js'))
          .reduce((sum, item) => sum + item.decodedBodySize, 0),
      }));
      samples.push(sample);
    } finally { await context.close(); }
  }
  return { samples, medianReadyMs: samples.map(s => s.readyMs).sort((a, b) => a - b)[3], initialJsBytes: samples[0].initialJsBytes };
}

async function run() {
  const { preview } = await import('vite');
  const serve = async dir => {
    const server = await preview({ build: { outDir: dir }, preview: { host: '127.0.0.1', port: 4173, strictPort: true } });
    return () => new Promise((resolve, reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
  };
  const v7 = await readFile(v7Path ?? resultDir + '/synthetic-full-backup.json', 'utf8');
  assert.equal(JSON.parse(v7).formatVersion, 7);
  const entries = [];
  let stop;
  try {
    stop = await serve(oldDir);
    for (const channel of ['chrome', 'msedge']) {
      const browser = await playwright.chromium.launch({ channel });
      const context = await isolatedContext(browser);
      const entry = { channel, browser, context, checks: [] };
      entries.push(entry);
      entry.measureBefore = await measure(browser);
      entry.legacy = await createLegacySnapshot(context);
      const page = await context.newPage();
      await navigate(page); await saved(page);
      await choose(page, v7);
      await page.locator('#backup-status').filter({ hasText: '备份操作失败' }).waitFor();
      assert.equal(await page.locator('#backup-preview').isVisible(), false);
      assert.deepEqual(JSON.parse(await download(page)).data, JSON.parse(entry.legacy).data);
      await page.close();
      entry.checks.push('v1.3 拒绝新版 v7 备份，旧工作区和实际量完整');
    }
    await stop(); stop = undefined;
    stop = candidateExe ? await processServer(path.resolve(candidateExe), ['--no-browser'], process.cwd(), true) : await serve('dist');
    for (const entry of entries) {
      entry.measureAfter = await measure(entry.browser);
      const page = await entry.context.newPage();
      await navigate(page); await saved(page);
      const legacy = JSON.parse(entry.legacy);
      const current = JSON.parse(await download(page));
      assert.deepEqual(current.data.workspace, legacy.data.workspace);
      await page.reload(); await saved(page);
      assert.deepEqual(JSON.parse(await download(page)).data.workspace, legacy.data.workspace);
      await chooseAndRestore(page, entry.legacy);
      const restored = JSON.parse(await download(page));
      assert.deepEqual(restored.data.workspace.head.counters, legacy.data.workspace.head.counters);
      assert.deepEqual(restored.data.workspace.records.find(x => x.draft.reactionName === '合成 v1.3 反应').draft,
        legacy.data.workspace.records.find(x => x.draft.reactionName === '合成 v1.3 反应').draft);
      await page.close();
      entry.checks.push('同源启动保留 v1.3 反应数据，重复启动幂等，v5 完整恢复保留投料及计数器');
    }
    const report = { buildBytes: { before: await staticBytes(oldDir), after: await staticBytes('dist') },
      browsers: entries.map(e => ({ channel: e.channel, version: e.browser.version(), checks: e.checks,
        before: e.measureBefore, after: e.measureAfter })) };
    await writeFile(resultDir + '/compat-report.json', JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, browsers: report.browsers.map(e => ({ ...e,
      before: { ...e.before, samples: undefined }, after: { ...e.after, samples: undefined } })) }, null, 2));
  } finally {
    await Promise.all(entries.map(e => e.browser.close()));
    await stop?.();
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
