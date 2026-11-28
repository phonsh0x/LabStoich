import { writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { createServer } from 'vite';

const vite = await createServer({ server: { middlewareMode: true, hmr: false }, logLevel: 'error' });
try {
  const { loadCatalog } = await vite.ssrLoadModule('/src/catalog/library.ts');
  const { createCatalogSearch } = await vite.ssrLoadModule('/src/catalog/search.ts');
  const started = performance.now();
  const { manifest, entries } = loadCatalog();
  const catalogValidationMs = performance.now() - started;
  const categories = Object.create(null);
  const regulationCounts = Object.create(null);
  const sources = new Set();
  const coverage = { nameZh: 0, nameEn: 0, cas: 0, formula: 0, mw: 0, smiles: 0, inchiKey: 0, physicalState: 0, density: 0 };
  for (const entry of entries) {
    for (const key of entry.categories) categories[key] = (categories[key] ?? 0) + 1;
    for (const key of Object.keys(coverage)) if (entry.record[key] != null) coverage[key]++;
    for (const item of entry.record.sources) sources.add(item.provider);
    for (const kind of new Set(entry.regulations.map(row => row.kind))) {
      regulationCounts[kind] = (regulationCounts[kind] ?? 0) + 1;
    }
  }
  const json = JSON.stringify({ manifest, entries });
  const result = {
    catalogVersion: manifest.catalogVersion, regulationVersion: manifest.regulationVersion,
    unique: entries.length, targetGap: Math.max(0, 1000 - entries.length), categories,
    coverage, knownLiquids: entries.filter(item => item.record.physicalState === 'liquid').length,
    knownLiquidsWithDensity: entries.filter(item => item.record.physicalState === 'liquid' && item.record.density).length,
    regulationCounts, recordsWithRegulatoryEvidence: entries.filter(item => item.regulations.length).length,
    unverifiedRegulatoryRecords: entries.filter(item => !item.regulations.length).length,
    compiledJsonBytes: Buffer.byteLength(json), sources: [...sources].sort(), identityConflicts: 0,
  };
  if (process.argv.includes('--bench')) {
    result.catalogValidationMs = catalogValidationMs;
    result.syntheticBenchmark = [1000, 3000, 10000].map(count => {
      const rows = Array.from({ length: count }, (_, i) => ({
        compound: { compoundId: 'synthetic:' + i, preferredName: '合成检索项 ' + i,
          nameEn: 'Synthetic' + i, aliases: ['Prefix' + i], averageMolarMass: { value: 140 + i / 200 } },
        categories: [], regulations: [],
      }));
      const start = performance.now();
      const search = createCatalogSearch(rows);
      const indexMs = performance.now() - start;
      for (const q of ['Synthetic583', 'Prefix301', 'Syntehtic583', '168.2', '合成检索项', 'Prefix']) search(q);
      const samples = [];
      for (let i = 0; i < 30; i++) {
        const q = ['Synthetic583', 'Prefix301', 'Syntehtic583', '168.2', '合成检索项', 'Prefix'][i % 6];
        const tick = performance.now();
        search(q);
        samples.push(performance.now() - tick);
      }
      return { count, indexMs, maxSearchMs: Math.max(...samples), medianSearchMs: samples.sort((a, b) => a - b)[15] };
    });
  }
  const output = process.argv.indexOf('--index-out');
  if (output >= 0) {
    if (!process.argv[output + 1]) throw new Error('--index-out requires a path');
    await writeFile(process.argv[output + 1], json + '\n', { flag: 'wx' });
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  await vite.close();
}
