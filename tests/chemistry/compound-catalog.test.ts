import { describe, expect, it } from 'vitest';
import { compoundConflicts, createCustomCompound, customEntry, customLibraryJson, parseCustomLibrary } from '../../src/catalog/custom';
import { planCatalogFill } from '../../src/catalog/fill';
import { loadCatalog } from '../../src/catalog/library';
import { createCatalogSearch } from '../../src/catalog/search';
import { formulaMass, validateCatalog } from '../../src/catalog/validation';
import { createBackup, parseBackup } from '../../src/storage/backup';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import type { ReagentRow } from '../../src/ui/model';
import { fullBackupFixture } from '../storage/full-backup-fixtures';

const { manifest, entries } = loadCatalog();
const find = (id: number) => entries.find(entry => entry.compound.compoundId === 'pubchem:' + id)!;
const search = createCatalogSearch(entries);
const record = find(8471).record!;
const draft = () => fullBackupFixture();
const customFields = {
  nameZh: '合成身份', nameEn: 'Synthetic identity', abbreviation: 'SYN', aliases: ['合成别名', '合成别名'],
  categories: ['合成分类'], cas: '', formula: '', mw: '168.2', salt: '', hydrate: '', reference: '合成验证夹具',
};

describe('离线化合物库', () => {
  it('独立版本化，所有收录条目有双语名称、平均摩尔质量和字段来源', () => {
    expect(manifest.catalogVersion).not.toBe(manifest.regulationVersion);
    expect(entries.length).toBeGreaterThanOrEqual(1000);
    expect(new Set(entries.map(entry => entry.compound.compoundId)).size).toBe(entries.length);
    expect(entries.every(entry => entry.record!.sources.some(source => source.fields.includes('mw')))).toBe(true);
    expect(find(15908).record!.form.salt).not.toBe(find(2723939).record!.form.salt);
    expect(find(15908).record!.mw).not.toBe(find(2723939).record!.mw);
    expect(find(5950).record!.inchiKey).not.toBe(find(71080).record!.inchiKey);
    expect(find(24463).record!.form.hydrate).toBeTruthy();
    expect(formulaMass('CuSO4·5H2O')).toBeCloseTo(249.68, 1);
    expect(formulaMass('LiCl')).toBeCloseTo(42.39, 2);
  });

  it('提供精确 CAS、分子式、名称、别名、前缀及拼写近似结果', () => {
    expect(search('121–44–8')[0]).toMatchObject({ entry: find(8471), reason: 'CAS' });
    const formulaMatches = search('C6H15N').filter(match => match.reason === '分子式');
    expect(formulaMatches.map(match => match.entry)).toEqual(expect.arrayContaining([find(8471), find(7912)]));
    expect(find(8471).record!.inchiKey).not.toBe(find(7912).record!.inchiKey);
    expect(search('c6h15n').some(match => match.reason === '分子式')).toBe(false);
    for (const query of ['Et3N', '三乙胺', 'Triethylamine', 'triethyla', 'triethlamine']) {
      expect(search(query)[0]?.entry).toBe(find(8471));
    }
    expect(search('醇胺').some(match => match.entry === find(7618))).toBe(true);
  });

  it('保留简称歧义，质量候选按小数误差排序且受容差约束', () => {
    expect(search('TEA').map(match => match.entry)).toEqual(expect.arrayContaining([find(8471), find(7618)]));
    expect(search('EDC').map(match => match.entry)).toEqual(expect.arrayContaining([find(15908), find(2723939)]));
    const target = customEntry(createCustomCompound(customFields));
    const farther = customEntry(createCustomCompound({ ...customFields, nameZh: '合成身份乙', mw: '168.48' }));
    const numeric = createCatalogSearch([farther, target]);
    expect(numeric('168.2').map(match => match.entry)).toEqual([target, farther]);
    expect(numeric('168.2', { tolerance: .2 })).toEqual([{ entry: target, difference: 0, reason: '摩尔质量近似' }]);
    expect(numeric('168', { tolerance: .19 })).toEqual([]);
  });

  it('按独立法规标签检索，空记录保持待核实', () => {
    expect(search('', { regulation: 'highly-toxic' }).map(match => match.entry)).toContain(find(33557));
    expect(search('16940-66-2', { regulation: 'hazardous' })[0]?.entry).toBe(find(4311764));
    expect(search('水', { regulation: 'unverified' }).map(match => match.entry)).toContain(find(962));
    expect(search('121-44-8', { regulation: 'unverified' })).toEqual([]);
    expect(validateCatalog([record], [{ ...find(8471).regulations[0], kind: 'ghs' }]).errors).toContain('法规分类记录无效');
  });

  it('报告重复、无效 CAS、平均质量冲突、错误水合和缺失来源', () => {
    expect(validateCatalog([record, record], []).errors.join()).toMatch(/ID 重复.*CAS 重复.*InChIKey.*CID/);
    expect(validateCatalog([{ ...record, cas: '121-44-9', mw: 50, formula: 'NaCl', form: { ...record.form, hydrate: 'pentahydrate' },
      sources: [] }], []).errors.join()).toMatch(/CAS.*分子式.*水合.*缺少字段来源/);
  });

  it('扩库后按实际结构保留常用简称、歧义和同盐不同水合物', () => {
    for (const [query, name] of [['DIPEA', 'N,N-二异丙基乙胺'], ['DMAP', '4-二甲氨基吡啶'],
      ['DCC', 'N,N′-二环己基碳二亚胺'], ['HATU', 'HATU 四甲基脲鎓六氟磷酸盐']]) {
      expect(search(query!).some(match => match.entry.compound.nameZh === name && match.reason === '名称或别名')).toBe(true);
    }
    expect(search('EDCI').map(match => match.entry)).toEqual(expect.arrayContaining([find(15908), find(2723939)]));
    const magnesium = entries.find(item => item.compound.nameZh === '无水氯化镁')!;
    const hexahydrate = find(24644);
    expect(magnesium.record?.form.hydrate).toBeNull();
    expect(hexahydrate.record?.form.hydrate).toBe('六水合物');
    expect(hexahydrate.record?.inchiKey).not.toBe(magnesium.record?.inchiKey);
    expect((hexahydrate.record?.mw ?? 0) - (magnesium.record?.mw ?? 0)).toBeCloseTo(108.09, 1);
  });

  it('位置异构体分开检索，保留明确的氘代与水合物组成', () => {
    const positions = [
      { id: 67970, name: '邻氟苯甲醛', key: 'ZWDVQMVZZYIAHO-UHFFFAOYSA-N' },
      { id: 68009, name: '间氟苯甲醛', key: 'PIKNVEVCWAAOMJ-UHFFFAOYSA-N' },
      { id: 68023, name: '对氟苯甲醛', key: 'UOQXIWFBQSVDPP-UHFFFAOYSA-N' },
    ];
    for (const { id, name, key } of positions) {
      expect(search(name)[0]?.entry).toBe(find(id));
      expect(find(id).record).toMatchObject({ inchiKey: key, formula: 'C7H5FO', mw: 124.11 });
    }
    expect(search('456-48-4')[0]?.entry).toBe(find(68009));
    const labelled = search('DMSO-d6')[0]?.entry.record;
    expect(labelled!.formula).toContain('[2H]6');
    expect(labelled!.mw).toBeCloseTo(84.17, 1);
    expect(labelled!.inchiKey).not.toBe(find(679).record!.inchiKey);
    expect(find(71474).record).toMatchObject({ formula: 'C6H5Na3O7·2H2O', form: { hydrate: '二水合物' } });
  });

  it('记录纯物质实测密度证据并将行政分类与 GHS 分别检索', () => {
    const ethanol = find(702).record!;
    expect(ethanol.density?.value).toBeGreaterThan(.78);
    expect(ethanol.density?.value).toBeLessThan(.80);
    expect(ethanol.density?.condition).toMatch(/纯物质液相/);
    expect(ethanol.sources.some(source => source.fields.includes('density'))).toBe(true);
    expect(search('16940-66-2', { regulation: 'ghs' })[0]?.entry).toBe(find(4311764));
    expect(search('16940-66-2', { regulation: 'explosive-precursor' })[0]?.entry).toBe(find(4311764));
    expect(search('水', { regulation: 'hazardous' }).map(match => match.entry)).not.toContain(find(962));
  });
});

describe('确认填充和用户库', () => {
  const row: ReagentRow = { ...draft().reaction.reagents[0]!, name: '合成手填名称', cas: '合成输入', mw: 99,
    purity: 98, purityKind: 'hplc-area-percent', eq: 2, density: .9, temp: 20, mode: 'volume', actualVolumeUL: 50,
    rawInputs: { mw: '99', density: '.9', eq: '2', purity: '98' } };

  it('计划显式提示身份覆盖，保留手工密度、当量、实际输入、纯度指标与模式', () => {
    const result = planCatalogFill(row, find(8471), false);
    expect(result.changes).toHaveLength(3);
    expect(result.patch).toMatchObject({ cas: '121-44-8', compoundReference: { id: 'pubchem:8471' } });
    expect({ ...row, ...result.patch }).toMatchObject({ purity: 98, purityKind: 'hplc-area-percent', eq: 2,
      actualVolumeUL: 50, mode: 'volume', density: .9, rawInputs: { purity: '98', eq: '2', density: '.9' } });
  });

  it('参考密度需要显式选择、相符温度和来源，商品溶液不自动填充', () => {
    const density = { value: .75, unit: 'g/mL' as const, temperatureC: 20, condition: '合成条件' };
    const entry = { ...find(8471), record: { ...record, density, sources: [{ ...record.sources[0]!, fields: ['density'] }] } };
    expect(planCatalogFill(row, entry, true).patch).toMatchObject({ density: .75,
      compoundReference: { density: { source: record.sources[0]!.url, temperatureC: 20, condition: '合成条件' } } });
    expect(() => planCatalogFill({ ...row, temp: 25 }, entry, true)).toThrow('温度');
    expect(() => planCatalogFill(row, { ...find(8471), record: { ...record, density: null } }, true)).toThrow('来源');
    expect(() => planCatalogFill(row, { ...entry, record: { ...entry.record, form: {
      ...record.form, kind: 'solution', concentration: { value: 2, unit: 'mol/L' },
    } } }, false)).toThrow('实测浓度');
  });

  it('更换库存瓶时明确报告原瓶号和库存密度绑定变更', () => {
    const result = planCatalogFill({ ...row, bottle: 'OLD-1', inventoryItemId: 'old', densitySelection: { kind: 'inventory',
      binding: { inventoryItemId: 'old', referenceIds: ['old-density'], bottleDensity: null },
      context: { items: [], compounds: [], references: [] }, request: { kind: 'none' } } },
      find(8471), false, { id: 'synthetic-bottle', number: 'SYN-1' });
    expect(result.changes.join()).toMatch(/关联.*瓶号.*密度绑定/);
    expect(result.patch).toMatchObject({ inventoryItemId: 'synthetic-bottle', bottle: 'SYN-1', densitySelection: { kind: 'manual' } });
  });

  it('校验用户字段和冲突，导入导出保留分类与来源并拒绝未知版本', () => {
    const first = createCustomCompound(customFields);
    const second = createCustomCompound({ ...customFields, reference: '合成二次依据' }, first);
    expect(second.compoundId).toBe(first.compoundId);
    expect(second.dataSources).toEqual(expect.arrayContaining([...first.dataSources]));
    expect(parseCustomLibrary(customLibraryJson([second]))).toEqual([second]);
    expect(second.aliases).toEqual(['合成别名']);
    expect(compoundConflicts([], [first, second])).toHaveLength(1);
    expect(compoundConflicts(entries.map(entry => entry.compound), [createCustomCompound({ ...customFields, cas: '121-44-8' })])).toHaveLength(1);
    expect(() => createCustomCompound({ ...customFields, mw: 'NaN' })).toThrow('摩尔质量');
    expect(() => parseCustomLibrary(customLibraryJson([second]).replace('"version": 1', '"version": 2'))).toThrow('版本');
  });

  it('旧数据仍输出原版本，新字段随新版备份无损往返', async () => {
    const legacy = draft();
    expect(JSON.parse((await encodeFullBackup(legacy)).json).formatVersion).toBe(2);
    expect(createBackup(legacy.reaction, legacy.layout).formatVersion).toBe(1);
    const reaction = { ...legacy.reaction, schemaVersion: 2 as const, reagents: [
      { ...legacy.reaction.reagents[0]!, ...planCatalogFill(row, find(8471), false).patch },
      ...legacy.reaction.reagents.slice(1),
    ] };
    const inventory = { ...legacy.inventory, compounds: [...legacy.inventory.compounds, createCustomCompound(customFields)] };
    const data = { ...legacy, reaction, inventory };
    const full = (await encodeFullBackup(data)).json;
    expect(await parseWorkbenchBackup(full)).toMatchObject({ formatVersion: 3, data });
    const partial = createBackup(reaction, data.layout);
    expect(parseBackup(JSON.stringify(partial))).toMatchObject({ formatVersion: 4, data: { reaction } });
    expect(() => parseBackup(JSON.stringify({ ...partial, formatVersion: 1 }))).toThrow();
  });
});
