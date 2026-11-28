import { expect, test } from 'vitest';
import { read, utils, write } from 'xlsx';
import { reusableExperiment, validExperiment } from '../../src/history/experiment';
import { initialWorkspace, lastModified, removeSeries } from '../../src/history/workspace';
import { aliasesByIdentity, defaultReactionSearch, findReactions } from '../../src/history/workspace-search';
import { createWorkbook, workbookFilename } from '../../src/history/xlsx-export';
import { parseWorkspace } from '../../src/storage/workspace-validation';
import { fullBackupFixture } from '../storage/full-backup-fixtures';
import { copyPlanDraft } from '../../src/ui/reaction-copy';

const stamp = '2026-11-28T07:00:00.000Z';
const fixture = () => initialWorkspace(fullBackupFixture().reaction, stamp);

test('手记产率必须有依据，日期和值需合法，计划模板舍弃结果字段', () => {
  expect(validExperiment({ date: '2026-02-29' })).toBe(false);
  expect(validExperiment({ date: '2024-02-29', yield: '65' })).toBe(false);
  expect(validExperiment({ yield: 65, yieldBasis: '合成依据' })).toBe(false);
  expect(validExperiment({ yield: '1e400', yieldBasis: '合成依据' })).toBe(false);
  const experiment = { date: '2024-02-29', yield: '65.5', yieldBasis: '合成参考底物及记录的系数关系', productMass: '0',
    plannedTemperature: '合成计划值', actualTemperature: '合成实测值' };
  expect(validExperiment(experiment)).toBe(true);
  expect(reusableExperiment(experiment)).toEqual({ plannedTemperature: '合成计划值' });
});

test('搜索跨化合物别名、项目简称及实验记录，支持日期、收藏和归档', () => {
  const workspace = fixture(), [record] = workspace.records;
  record!.experiment = { number: 'S-001', notes: '合成记录', status: '进行中' };
  record!.favorite = true;
  record!.modifiedAt = stamp;
  workspace.head.series.push({ id: 'synthetic-series', name: '合成系列', projectId: record!.projectId, description: '' });
  record!.seriesId = 'synthetic-series';
  const compound = structuredClone(fullBackupFixture().inventory.compounds[0]!);
  const reagent = record!.draft.reagents[0]!;
  Object.assign(reagent, { cas: '64-17-5' });
  const aliases = aliasesByIdentity([{ ...compound, cas: reagent.cas, aliases: ['XYZ-alt'] }]);
  const query = { ...defaultReactionSearch, query: 'ｘｙｚ-alt RXN S-001', series: 'synthetic-series', status: '进行中', favorites: true,
    from: '2026-11-01', to: '2026-11-30' };
  expect(findReactions(workspace, query, aliases)[0]).toMatchObject({ record, location: '默认项目 / 合成系列', match: 'XYZ-alt · RXN · S-001' });
  expect(lastModified(record!)).toBe(stamp);
  record!.archived = true;
  expect(findReactions(workspace, query, aliases)).toEqual([]);
  expect(findReactions(workspace, { ...query, archived: 'only' }, aliases)).toHaveLength(1);
  const before = structuredClone(record!);
  removeSeries(workspace, 'synthetic-series');
  expect(workspace.records).toEqual([{ ...before, seriesId: null }]);
});

test('工作区备份模板保留，拒绝把实际投料和产率作为模板', () => {
  const workspace = fixture();
  const draft = copyPlanDraft(workspace.records[0]!.draft);
  workspace.head.templates.push({ id: 'synthetic-template', name: '合成模板', description: '', category: '',
    tags: '', favorite: true, archived: false, sourceId: workspace.head.activeId, draft, experiment: { purpose: '复用夹具' } });
  expect(parseWorkspace(workspace)).toEqual(workspace);
  const template = workspace.head.templates[0]!;
  template.draft.reagents[0]!.actualMassMg = 100;
  expect(() => parseWorkspace(workspace)).toThrow();
  template.draft.reagents[0]!.actualMassMg = null;
  template.experiment = { yield: '20', yieldBasis: '合成测试说明' };
  expect(() => parseWorkspace(workspace)).toThrow();
});

test('真实 XLSX 保存中文和数字，屏蔽公式语义并保留空值', () => {
  const workspace = fixture(), item = workspace.records[0]!;
  item.draft = { ...item.draft, reactionName: '【合成】反应/名称:*?'.repeat(5) };
  item.experiment = { notes: '=1+2', yield: '27.5', yieldBasis: '人工记录的系数关系' };
  Object.assign(item.draft.reagents[0]!, { name: '=4+7', mw: 100, actualMassMg: 50, actualVolumeUL: null });
  const { workbook, name } = createWorkbook(workspace, { projectId: item.projectId }, { amount: 'both', details: true });
  const binary = write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
  expect(binary.subarray(0, 4)).toEqual(Buffer.from([0x50, 0x4b, 3, 4]));
  const book = read(binary, { type: 'buffer' });
  expect(book.SheetNames).toHaveLength(2);
  expect(book.SheetNames[0]).toBe('项目总览');
  expect(book.SheetNames[1]!.length).toBeLessThanOrEqual(31);
  expect(book.SheetNames[1]).not.toMatch(/[\[\]:*?/\\]/);
  const sheet = book.Sheets[book.SheetNames[1]!]!;
  const values = utils.sheet_to_json<(string | number | undefined)[]>(sheet, { header: 1, raw: true });
  const header = values.findIndex(row => row[0] === '试剂名称'), written = values[header + 1]!;
  expect(written[0]).toBe('=4+7');
  expect(written[values[header]!.indexOf('实际质量（mg）')]).toBe(50);
  expect(written[values[header]!.indexOf('实际体积（µL）')]).toBeUndefined();
  expect(sheet['A' + String(header + 2)]).toMatchObject({ t: 's', v: '=4+7' });
  expect(sheet['A' + String(header + 2)]).not.toHaveProperty('f');
  expect(values.find(row => row[0] === '实验备注')?.[1]).toBe('=1+2');
  expect(values.find(row => String(row[0]).startsWith('实际产率'))?.[1]).toBe(27.5);
  expect(workbookFilename(name + '/?', new Date(stamp), 'abc')).toMatch(/^LabStoich-默认项目__-20261128T070000-abc\.xlsx$/);
  const direct = createWorkbook(workspace, { reactionId: item.id }, { amount: 'actual', details: false }).workbook;
  const minimal = utils.sheet_to_json<string[]>(direct.Sheets[direct.SheetNames[0]!]!, { header: 1 }).flat();
  expect(minimal).not.toContain('计划质量（mg）');
  expect(minimal).not.toContain('实验备注');
});
