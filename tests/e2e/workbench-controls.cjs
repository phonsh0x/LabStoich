const assert = require('node:assert/strict');

const columnIds = {
  standard: ['name', 'eq', 'mw', 'mmol', 'dose'],
  liquid: ['name', 'eq', 'mw', 'density', 'mmol', 'mode', 'dose'],
  solution: ['name', 'eq', 'mw', 'purity', 'density', 'mmol', 'mode', 'dose'],
};

async function assertColumnPreset(page, preset) {
  const panel = page.locator('#column-panel');
  if (await panel.isHidden()) await page.locator('#btn-columns').click();
  assert.equal(await panel.locator('[data-preset][aria-pressed="true"]').getAttribute('data-preset'), preset);
  assert.deepEqual(await page.locator('.dose-table th[data-col]').evaluateAll(headers => headers.map(h => h.dataset.col)), columnIds[preset]);
  await panel.locator('[data-panel-close]').click();
}

async function selectColumnPreset(page, preset) {
  await page.locator('#btn-columns').click();
  await page.locator(`#column-panel [data-preset="${preset}"]`).click();
  await assertColumnPreset(page, preset);
}

async function selectDose(page, row, choice) {
  await page.locator(`tr[data-row="${row}"] [data-action="dose-mode"]`).click();
  await page.locator(`body > #dose-menu [data-dose-choice="${choice}"]`).click();
  assert.equal(await page.locator('#dose-menu').count(), 0);
}

module.exports = { assertColumnPreset, selectColumnPreset, selectDose };
