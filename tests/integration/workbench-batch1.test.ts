import { describe, expect, test } from 'vitest';
import type { CatalogEntry } from '../../src/catalog/types';
import type { ReagentRow } from '../../src/ui/model';
import { calculateWorkbench } from '../../src/ui/calculation';
import { canDefaultCatalogDensity, isEmptyReagentRow } from '../../src/ui/compound-library';
import { issueBarWarnings } from '../../src/ui/issue-bar';
import {
  buildNameIndex,
  canUseCatalogDensity,
  matchNameQuery,
  normalizeNameQuery,
} from '../../src/ui/mw-predict';

function makeEntry(
  id: string,
  nameZh: string,
  options: {
    nameEn?: string;
    abbreviation?: string | null;
    aliases?: string[];
    cas?: string | null;
    mw?: number | null;
    density?: { value: number; temperatureC: number; condition: string } | null;
    densityEvidence?: boolean;
    solution?: boolean;
    custom?: boolean;
  } = {},
): CatalogEntry {
  const mw = options.mw === undefined ? 101.19 : options.mw;
  const density = options.density ?? null;
  const hasDensityEvidence = options.densityEvidence ?? Boolean(density);
  return {
    compound: {
      compoundId: id,
      preferredName: nameZh,
      nameZh,
      nameEn: options.nameEn ?? nameZh,
      aliases: options.aliases ?? [],
      abbreviation: options.abbreviation ?? null,
      cas: options.cas ?? null,
      molecularFormula: 'C6H15N',
      averageMolarMass: mw === null ? null : { kind: 'average', unit: 'g/mol', value: mw },
      chemicalForm: { saltForm: null, hydrationState: null },
      verificationStatus: options.custom ? 'user-input' : 'unverified',
      dataSources: [
        {
          sourceId: `${id}:src`,
          kind: options.custom ? 'user-input' : 'external-reference',
          reference: 'test-source',
          fields: ['preferredName'],
        },
      ],
      ...(options.custom ? { catalogCategories: ['自定义'] } : {}),
    },
    categories: options.custom ? ['自定义'] : ['试剂'],
    regulations: [],
    ...(options.custom
      ? {}
      : {
          record: {
            id,
            nameZh,
            nameEn: options.nameEn ?? nameZh,
            aliases: options.aliases ?? [],
            abbreviation: options.abbreviation ?? null,
            cas: options.cas ?? null,
            formula: 'C6H15N',
            mw: mw ?? 0,
            smiles: null,
            inchiKey: null,
            pubChemCid: null,
            categories: ['试剂'],
            uses: [],
            physicalState: density ? 'liquid' : 'solid',
            density: density ? { ...density, unit: 'g/mL' } : null,
            form: {
              kind: options.solution ? 'solution' : 'pure',
              salt: null,
              hydrate: null,
              solvate: null,
              stereochemistry: null,
              concentration: null,
            },
            sources: hasDensityEvidence
              ? [
                  {
                    fields: ['density'],
                    provider: 'test',
                    record: 'ref',
                    url: 'https://example.invalid/density',
                    licence: 'MIT',
                    verifiedOn: '2026-11-28',
                  },
                ]
              : [],
          },
        }),
  };
}

function makeRow(patch: Partial<ReagentRow> = {}): ReagentRow {
  return {
    id: 'r-test',
    inventoryItemId: null,
    purityKind: 'unknown',
    densitySelection: { kind: 'manual' },
    rawInputs: {},
    name: '',
    cas: '',
    mw: null,
    eq: 1,
    purity: null,
    density: null,
    temp: null,
    mode: 'mass',
    actualMassMg: null,
    actualVolumeUL: null,
    bottle: '',
    note: '',
    ...patch,
  };
}

describe('Batch 1 名称联想与密度带入纯逻辑', () => {
  const triethylamine = makeEntry('pubchem:8471', '三乙胺', {
    nameEn: 'Triethylamine',
    abbreviation: 'TEA',
    aliases: ['Et3N'],
    cas: '121-44-8',
    mw: 101.19,
    density: { value: 0.741975, temperatureC: 10, condition: '纯物质液相' },
  });
  const triethylamineHcl = makeEntry('pubchem:11157', '三乙胺盐酸盐', {
    nameEn: 'Triethylamine hydrochloride',
    aliases: ['Et3N·HCl'],
    cas: '554-68-7',
    mw: 137.65,
  });
  const ethanol = makeEntry('pubchem:702', '乙醇', {
    nameEn: 'Ethanol',
    abbreviation: 'EtOH',
    cas: '64-17-5',
    mw: 46.07,
    density: { value: 0.789, temperatureC: 20, condition: '纯物质液相' },
  });
  const solution = makeEntry('sol:1', '三乙胺溶液', {
    aliases: ['Et3N'],
    solution: true,
    density: { value: 0.8, temperatureC: 20, condition: '溶液' },
  });
  const custom = makeEntry('custom:1', '自定义胺', {
    aliases: ['MyAmine'],
    mw: null,
    custom: true,
  });

  const index = buildNameIndex([triethylamine, triethylamineHcl, ethanol, solution, custom]);

  test('支持简称、中文名、英文名、CAS 前缀与完整号匹配，过滤商品溶液并保留自定义条目', () => {
    expect(normalizeNameQuery('  ')).toBeNull();
    expect(normalizeNameQuery(' １２１—４４−８ ')).toBe('121-44-8');

    const byAlias = matchNameQuery(index, 'Et3N');
    expect(byAlias?.matches[0]?.item.name).toBe('三乙胺');
    expect(byAlias?.matches.some((m) => m.item.entry.compound.compoundId === 'sol:1')).toBe(false);

    const byZh = matchNameQuery(index, '三乙胺');
    expect(byZh?.matches.map((m) => m.item.name)).toEqual(['三乙胺', '三乙胺盐酸盐']);

    const byAbbr = matchNameQuery(index, 'tea');
    expect(byAbbr?.matches[0]?.item.name).toBe('三乙胺');

    const byCasPrefix = matchNameQuery(index, '121-44');
    expect(byCasPrefix?.matches[0]?.item.name).toBe('三乙胺');

    const byCustom = matchNameQuery(index, 'myamine');
    expect(byCustom?.matches[0]?.item.name).toBe('自定义胺');
    expect(byCustom?.matches[0]?.item.isCustom).toBe(true);
  });

  test('canUseCatalogDensity 与 canDefaultCatalogDensity 尊重温度与来源证据', () => {
    expect(canUseCatalogDensity(makeRow({ temp: null }), triethylamine)).toBe(true);
    expect(canUseCatalogDensity(makeRow({ temp: 10 }), triethylamine)).toBe(true);
    expect(canUseCatalogDensity(makeRow({ temp: 25 }), triethylamine)).toBe(false);
    expect(canUseCatalogDensity(makeRow({ temp: null }), triethylamineHcl)).toBe(false);
    expect(canUseCatalogDensity(makeRow({ temp: null }), solution)).toBe(false);

    const noEvidence = makeEntry('no-ev', '无证据液体', {
      density: { value: 0.9, temperatureC: 20, condition: 'test' },
      densityEvidence: false,
    });
    expect(canUseCatalogDensity(makeRow(), noEvidence)).toBe(false);

    expect(canDefaultCatalogDensity(ethanol, undefined)).toBe(true);
    expect(canDefaultCatalogDensity(ethanol, makeRow({ temp: 20 }))).toBe(true);
    expect(canDefaultCatalogDensity(ethanol, makeRow({ temp: 35 }))).toBe(false);
    expect(canDefaultCatalogDensity(triethylamineHcl, undefined)).toBe(false);
  });
});

describe('Batch 1 空行判断与底栏异常坞降噪纯逻辑', () => {
  test('isEmptyReagentRow 精确区分空白行与已录入行', () => {
    expect(isEmptyReagentRow(makeRow())).toBe(true);
    expect(isEmptyReagentRow(makeRow({ eq: 1.5 }))).toBe(true);
    expect(isEmptyReagentRow(makeRow({ name: '底物 A' }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ mw: 120 }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ rawInputs: { mw: 'bad' } }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ cas: '64-17-5' }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ density: 0.789 }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ actualMassMg: 100 }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ bottle: 'B-01' }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ note: '备注' }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ inventoryItemId: 'item-1' }))).toBe(false);
    expect(isEmptyReagentRow(makeRow({ compoundReference: { id: 'pubchem:702', source: 'ref' } }))).toBe(false);
  });

  test('issueBarWarnings 过滤未填纯度估算与手填密度常态提示，保留非质量纯度告警', () => {
    const rows = [
      makeRow({ id: 'r1', mw: 198, eq: 1, actualMassMg: 1000, purity: 100, purityKind: 'mass-percent' }),
      makeRow({ id: 'r2', mw: 201, eq: 1.1, purity: null, purityKind: 'unknown' }),
      makeRow({ id: 'r3', mw: 101.19, eq: 1.5, mode: 'volume', density: 0.726, purity: null, purityKind: 'unknown' }),
      makeRow({ id: 'r4', mw: 150, eq: 1, purity: 98, purityKind: 'hplc-area-percent' }),
    ];
    const results = calculateWorkbench(rows, 'r1');

    expect(issueBarWarnings(results.get('r1')!)).toEqual([]);
    expect(results.get('r2')!.purityAssumption).toBe('missing');
    expect(issueBarWarnings(results.get('r2')!)).toEqual([]);
    expect(results.get('r3')!.warnings.length).toBeGreaterThan(0);
    expect(issueBarWarnings(results.get('r3')!)).toEqual([]);
    expect(issueBarWarnings(results.get('r4')!)).toHaveLength(1);
    expect(issueBarWarnings(results.get('r4')!)[0]).toContain('非质量纯度指标');
  });
});
