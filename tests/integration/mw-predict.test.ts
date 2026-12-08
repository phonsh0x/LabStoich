import { describe, expect, test } from 'vitest';
import type { CatalogEntry } from '../../src/catalog/types';
import { buildMwIndex, matchMwPrefix, normalizeMwPrefix } from '../../src/ui/mw-predict';

function makeEntry(
  id: string,
  name: string,
  mw: number | null,
  options: { cas?: string | null; formula?: string | null; solution?: boolean; custom?: boolean } = {},
): CatalogEntry {
  return {
    compound: {
      compoundId: id,
      preferredName: name,
      nameZh: name,
      nameEn: name,
      aliases: [],
      abbreviation: null,
      cas: options.cas ?? null,
      molecularFormula: options.formula ?? null,
      averageMolarMass: mw === null ? null : { kind: 'average', unit: 'g/mol', value: mw },
      chemicalForm: { saltForm: null, hydrationState: null },
      verificationStatus: options.custom ? 'user-input' : 'unverified',
      dataSources: [
        {
          sourceId: `${id}:src`,
          kind: options.custom ? 'user-input' : 'external-reference',
          reference: 'test-source',
          fields: ['preferredName', 'averageMolarMass'],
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
            nameZh: name,
            nameEn: name,
            aliases: [],
            abbreviation: null,
            cas: options.cas ?? null,
            formula: options.formula ?? null,
            mw: mw ?? 0,
            smiles: null,
            inchiKey: null,
            pubChemCid: null,
            categories: ['试剂'],
            uses: [],
            physicalState: 'solid',
            density: null,
            form: {
              kind: options.solution ? 'solution' : 'pure',
              salt: null,
              hydrate: null,
              solvate: null,
              stereochemistry: null,
              concentration: null,
            },
            sources: [],
          },
        }),
  };
}

describe('分子量前缀实时预测纯函数', () => {
  const sampleEntries: CatalogEntry[] = [
    makeEntry('c-200', '化合物200', 200, { cas: '100-00-1', formula: 'C10H20O4' }),
    makeEntry('c-210', '化合物210', 210, { cas: '100-00-2', formula: 'C11H14O4' }),
    makeEntry('c-256', '化合物256', 256, { cas: '100-00-3', formula: 'C16H32O2' }),
    makeEntry('c-256-4', '化合物256.4', 256.4, { cas: '100-00-4', formula: 'C16H32O2' }),
    makeEntry('c-258', '化合物258', 258, { cas: '100-00-5', formula: 'C15H14O4' }),
    makeEntry('c-180', '葡萄糖', 180.156, { cas: '50-99-7', formula: 'C6H12O6' }),
    makeEntry('custom:11111111-1111-1111-1111-111111111111', '自定义257', 257.3, { custom: true }),
    makeEntry('c-sol', '商品溶液250', 250, { solution: true }),
    makeEntry('c-null', '无分子量条目', null),
  ];

  const index = buildMwIndex(sampleEntries);

  test('2 -> 25 递进筛选并包含自定义化合物、过滤商品溶液与空分子量条目', () => {
    const step1 = matchMwPrefix(index, '2');
    expect(step1).not.toBeNull();
    expect(step1!.total).toBe(6);
    expect(step1!.matches.map((m) => m.item.mw)).toEqual([200, 210, 256, 256.4, 257.3, 258]);

    const step2 = matchMwPrefix(index, '25');
    expect(step2).not.toBeNull();
    expect(step2!.total).toBe(4);
    expect(step2!.matches.map((m) => m.item.mw)).toEqual([256, 256.4, 257.3, 258]);
    expect(step2!.matches.some((m) => m.item.isCustom && m.item.name === '自定义257')).toBe(true);
  });

  test('支持小数点前缀与标准值/两位小数兼容匹配，且精确值优先', () => {
    const dot = matchMwPrefix(index, '256.');
    expect(dot).not.toBeNull();
    expect(dot!.matches.map((m) => m.matchedText)).toEqual(['256.00', '256.4']);

    const exactFixed = matchMwPrefix(index, '256.40');
    expect(exactFixed).not.toBeNull();
    expect(exactFixed!.matches.map((m) => [m.item.mw, m.matchedText, m.exact])).toEqual([[256.4, '256.40', true]]);

    const rounded = matchMwPrefix(index, '180.16');
    expect(rounded).not.toBeNull();
    expect(rounded!.matches.map((m) => [m.item.name, m.matchedText])).toEqual([['葡萄糖', '180.16']]);

    const rawThreeDecimals = matchMwPrefix(index, '180.15');
    expect(rawThreeDecimals).not.toBeNull();
    expect(rawThreeDecimals!.matches.map((m) => [m.item.name, m.matchedText])).toEqual([['葡萄糖', '180.156']]);

    const exactFirst = matchMwPrefix(index, '256');
    expect(exactFirst!.matches[0]!.item.mw).toBe(256);
    expect(exactFirst!.matches[0]!.exact).toBe(true);
  });

  test('空值与非合法数字前缀不触发预测', () => {
    for (const raw of ['', '   ', 'abc', '-25', '.5', '25.1.2', '25e2', 'NaN', '25a']) {
      expect(normalizeMwPrefix(raw)).toBeNull();
      expect(matchMwPrefix(index, raw)).toBeNull();
    }
    expect(normalizeMwPrefix('  256.4  ')).toBe('256.4');
  });

  test('结果条数默认上限 10 条并保留完整 total 计数', () => {
    const many = Array.from({ length: 15 }, (_, i) =>
      makeEntry(`bulk-${String(i).padStart(2, '0')}`, `样品${i}`, 300 + i * 0.5),
    );
    const bulkIndex = buildMwIndex(many);
    const res = matchMwPrefix(bulkIndex, '30');
    expect(res).not.toBeNull();
    expect(res!.total).toBe(15);
    expect(res!.matches).toHaveLength(10);
    expect(res!.matches[0]!.item.mw).toBe(300);
    expect(res!.matches[9]!.item.mw).toBe(304.5);
  });
});
