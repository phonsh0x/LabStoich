import { expect, test } from 'vitest';
import { allocateName, DEFAULT_PROJECT, destination, initialWorkspace, preserveCounters, removeProject, type Project } from '../../src/history/workspace';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import { parseWorkspace } from '../../src/storage/workspace-validation';
import { calculateWorkbench } from '../../src/ui/calculation';
import { copyPlanDraft } from '../../src/ui/reaction-copy';
import { fullBackupFixture } from './full-backup-fixtures';

const now = '2026-11-28T01:00:00.000Z';
const fixture = () => initialWorkspace(fullBackupFixture().reaction, now);
const project: Project = { id: 'synthetic-project', name: '合成课题', short: 'ABC', description: '', notes: '', color: '#123abc', archived: false };

test('默认项目和本地日期，按项目独立计数，编号自然扩展', () => {
  const { head } = fixture(), system = head.projects[0]!, date = new Date(2026, 10, 28, 23, 59);
  expect(system).toMatchObject({ id: DEFAULT_PROJECT, name: '默认项目', short: 'RXN' });
  expect(allocateName(head, system, date)).toBe('RXN-20261128-001');
  expect(allocateName(head, project, date)).toBe('ABC-20261128-001');
  system.short = 'RENAMED';
  expect(allocateName(head, system, date)).toBe('RENAMED-20261128-002');
  head.counters[0]!.last = 999;
  expect(allocateName(head, system, date)).toBe('RENAMED-20261128-1000');
  expect(allocateName(head, system, new Date(2026, 10, 29, 0, 1))).toBe('RENAMED-20261129-001');
});

test('删除非空项目仅迁移归属，保护默认项目，拒绝目标串联', () => {
  const workspace = fixture(), [record] = workspace.records;
  workspace.head.projects.push(project);
  workspace.head.series.push({ id: 'series', projectId: project.id, name: '合成系列', description: '' });
  Object.assign(record!, { projectId: project.id, seriesId: 'series' });
  const original = structuredClone(record!);
  expect(() => destination(workspace.head, { projectId: DEFAULT_PROJECT, seriesId: 'series' })).toThrow('不属于');
  expect(() => removeProject(workspace, DEFAULT_PROJECT)).toThrow('不能删除');
  removeProject(workspace, project.id);
  expect(workspace.records).toStrictEqual([{ ...original, projectId: DEFAULT_PROJECT, seriesId: null }]);
  expect(workspace.head.series).toHaveLength(0);
  expect(parseWorkspace(workspace)).toStrictEqual(workspace);
});

test('完整备份 v5 保留独立记录及引用，并拒绝不一致的活动投料', async () => {
  const data = fullBackupFixture(), workspace = initialWorkspace(data.reaction, now);
  const other = structuredClone(workspace.records[0]!);
  other.id = 'synthetic-other';
  other.draft = { ...other.draft, reactionId: other.id, reactionName: '另一条合成反应' };
  workspace.records.push(other);
  const result = await encodeFullBackup({ ...data, workspace }, now);
  expect(await parseWorkbenchBackup(result.json)).toMatchObject({ formatVersion: 5, databaseVersion: 3, data: { workspace } });
  await expect(encodeFullBackup({ ...data, reaction: other.draft, workspace }, now)).rejects.toThrow();
  workspace.records.push(other);
  expect(() => parseWorkspace(workspace)).toThrow('重复');
});

test('恢复计数器取较大值，当天已使用的编号不回收', () => {
  const { head } = fixture(), day = new Date(2026, 10, 28);
  allocateName(head, head.projects[0]!, day);
  const backup = structuredClone(head);
  allocateName(head, head.projects[0]!, day);
  preserveCounters(backup, head);
  expect(allocateName(backup, backup.projects[0]!, day)).toBe('RXN-20261128-003');
});

test('复制与计划缩放不改历史实际值，固定溶剂体积无需分子量', () => {
  const source = fullBackupFixture().reaction;
  const base = source.reagents.find(row => row.id === source.baselineReagentId)!;
  const solvent = source.reagents.find(row => row.id !== base.id)!;
  Object.assign(base, { mw: 100, eq: 1, actualMassMg: 100, mode: 'mass', purity: 100, purityKind: 'mass-percent', rawInputs: {} });
  Object.assign(solvent, { mw: null, mode: 'volume' });
  const original = structuredClone(source);
  const copy = copyPlanDraft(source);
  expect(copy.reagents.every(row => row.actualMassMg === null && row.actualVolumeUL === null && row.inventoryItemId === null)).toBe(true);
  const plan = { baseline: { value: 2, unit: 'mmol' as const }, fixed: [{ rowId: solvent.id, amount: { value: 123, unit: 'uL' as const } }] };
  const predictions = calculateWorkbench(copy.reagents, copy.baselineReagentId, undefined, plan);
  expect(predictions.get(base.id)).toMatchObject({ mmol: 2, massMg: 200, actualMmol: null });
  expect(predictions.get(solvent.id)).toMatchObject({ mmol: null, volumeUL: 123 });
  expect(source).toStrictEqual(original);
  expect(calculateWorkbench(source.reagents, source.baselineReagentId).get(base.id)?.actualMmol).toBe(1);
});
