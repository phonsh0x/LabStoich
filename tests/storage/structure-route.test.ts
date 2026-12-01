import { expect, test } from 'vitest';
import { DEFAULT_PROJECT, initialWorkspace, removeProject } from '../../src/history/workspace';
import type { StructureRoute } from '../../src/history/structure-route';
import { createBackup, parseBackup } from '../../src/storage/backup';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import { decodeRouteEvidence, encodeRouteEvidence } from '../../src/storage/route-evidence';
import { parseWorkspace } from '../../src/storage/workspace-validation';
import { importStructureDocument } from '../../src/structure-import/document';
import { createRouteExperiment } from '../../src/structure-import/route-experiment';
import { StructureImportSession } from '../../src/structure-import/session';
import { emptyArchive, fullBackupFixture } from './full-backup-fixtures';

// Original synthetic test route. The structure corpus is maintained separately.
const demo = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE CDXML SYSTEM "http://www.cambridgesoft.com/xml/cdxml.dtd">
<CDXML>
 <page id="1">
  <fragment id="10"><n id="11" p="12 16"/><n id="12" p="22 10"/><n id="13" p="32 16" Element="8"/><b B="11" E="12"/><b B="12" E="13" Order="2"/></fragment>
  <fragment id="20"><n id="21" p="102 16"/><n id="22" p="112 10"/><n id="23" p="122 16" Element="8"/><b B="21" E="22"/><b B="22" E="23"/></fragment>
  <fragment id="30"><n id="31" p="192 16"/><n id="32" p="202 10"/><n id="33" p="212 16" Element="8"/><n id="34" p="202 0" Element="8"/><b B="31" E="32"/><b B="32" E="33"/><b B="32" E="34" Order="2"/></fragment>
  <t id="70"><s>示例步骤 1</s></t>
  <t id="71"><s>模拟收得量</s></t>
  <graphic id="80" GraphicType="Line" ArrowType="FullHead" SupersededBy="90"/>
  <arrow id="90" ArrowheadHead="Full" ArrowheadType="Solid" Tail3D="45 13 0" Head3D="80 13 0"/>
  <arrow id="91" ArrowheadHead="Full" ArrowheadType="Solid" Tail3D="135 13 0" Head3D="170 13 0"/>
  <scheme id="95">
   <step id="96" ReactionStepReactants="10" ReactionStepProducts="20" ReactionStepArrows="80" ReactionStepObjectsAboveArrow="70" ReactionStepObjectsBelowArrow="71"/>
   <step id="97" ReactionStepReactants="20" ReactionStepProducts="30" ReactionStepArrows="91"/>
  </scheme>
 </page>
</CDXML>`;
const when = '2026-11-30T12:00:00.000Z';
const unknown = '<fragment id="108"><n id="109" p="30 0" NodeType="GenericNickname"><t><s>Unknown-R</s></t></n></fragment>';
const xml = demo.replace('</page>', unknown + '</page>');
const confirm = { composition: true, form: true, mass: true, identity: false };
const hand = (name: string, formula: string) => ({ name, formula, mass: null, reference: '合成参考',
  form: { salt: '', hydrate: '', solvate: '' }, massOnly: false });
const importFile = (source = xml) => new StructureImportSession({ name: 'fixture.cdxml', bytes: new TextEncoder().encode(source).length },
  importStructureDocument(source));
const summaryFor = (session: StructureImportSession): StructureRoute => ({ id: session.id, name: '合成路线', archived: false,
  projectId: DEFAULT_PROJECT, revision: 1, stepIds: session.allSteps().map(step => step.id) });

test('恢复部分识别、完整原图、确认状态和冻结的生效质量，人工新增步骤继续分配独立身份', () => {
  const session = importFile();
  session.correct('108', hand('人工补充', 'C2H6O'));
  session.confirmMaterial('108', confirm);
  session.addManualStep();
  const summary = summaryFor(session);
  const packed = encodeRouteEvidence(summary.id, session.snapshot());
  const resumed = StructureImportSession.resume(decodeRouteEvidence(packed, summary));
  expect(resumed.snapshot()).toStrictEqual(session.snapshot());
  expect(resumed.candidate('108').evidence.issues).toContainEqual(expect.stringContaining('Unknown-R'));
  expect(resumed.values('108')).toMatchObject({ name: '人工补充', average: 46.069 });
  expect(resumed.calculationMaterial('108').identityStatus).toBe('withheld');
  expect(resumed.addManualStep()).toBe('manual-2');
  resumed.correct('108', hand('替代组成', 'C2H4O'));
  expect(() => resumed.calculationMaterial('108')).toThrow('尚缺');
  expect(session.calculationMaterial('108').mw).toBe(46.069);
});

test('从指定步骤创建不含当量和实际量的新实验，冻结材料并防止同一提交产生两条记录', async () => {
  const session = importFile();
  for (const id of ['10', '20', '30']) session.confirmMaterial(id, confirm);
  session.updateRoles('96', { '10': 'starting-material', '20': 'target' }, true);
  session.updateRoles('97', { '108': 'intermediate', '30': 'target' }, true);
  session.reuseIntermediate('96', '97', '108');
  const summary = summaryFor(session), data = fullBackupFixture(emptyArchive);
  const workspace = initialWorkspace(data.reaction, when);
  workspace.head.routes = [summary];
  const open = StructureImportSession.resume(decodeRouteEvidence(encodeRouteEvidence(summary.id, session.snapshot()), summary));
  const before = createRouteExperiment(workspace, summary, open, '97', ['108'], 'first', new Date(when));
  expect(createRouteExperiment(workspace, summary, open, '97', ['108'], 'first')).toBe(before);
  expect(workspace.records).toHaveLength(2);
  expect(before.draft).toMatchObject({ baselineReagentId: null, reagents: [{ name: '对象 20', mw: 46.069, eq: null, actualMassMg: null,
    actualVolumeUL: null, inventoryItemId: null, formulaSnapshot: { formula: 'C2H6O' } }] });
  expect(before.experiment).toMatchObject({ productMw: '60.052', routeSnapshot: {
    reactants: [{ intermediateFrom: '96', material: { id: '108', name: '对象 20' } }] } });
  const original = structuredClone(before);
  session.correct('20', hand('上游新名称', 'C2H6O'));
  session.confirmMaterial('20', confirm);
  session.reuseIntermediate('96', '97', '108');
  const updated = { ...summary, revision: 2, name: '合成路线改名' };
  workspace.head.routes = [updated];
  expect(() => createRouteExperiment(workspace, summary, open, '97', ['108'], 'stale')).toThrow('路线已修改');
  const second = createRouteExperiment(workspace, updated, session, '97', ['108'], 'second', new Date(when));
  expect(second.draft.reactionName).not.toBe(before.draft.reactionName);
  expect(second.draft.reagents[0]!.name).toBe('上游新名称');
  expect(before).toStrictEqual(original);
  expect(() => parseWorkspace(workspace)).not.toThrow();

  const single = createBackup(before.draft, data.layout, when, before.experiment);
  expect(parseBackup(JSON.stringify(single))).toMatchObject({ formatVersion: 10, data: { experiment: before.experiment } });
  expect(single.data).not.toHaveProperty('route');
  const full = { ...data, reaction: second.draft, workspace, routes: [encodeRouteEvidence(updated.id, session.snapshot())] };
  const encoded = await encodeFullBackup(full, when);
  expect(await parseWorkbenchBackup(encoded.json)).toMatchObject({ formatVersion: 9, databaseVersion: 4, data: full });
  await expect(encodeFullBackup({ ...full, routes: [] }, when)).rejects.toThrow('路线证据');
  const invalid = structuredClone(full);
  invalid.workspace.records[1]!.route!.stepId = 'manual-999';
  await expect(encodeFullBackup(invalid, when)).rejects.toThrow('工作区');

  const project = { id: 'synthetic-project', name: '合成项目', short: 'TEST', description: '', notes: '', color: '#123456', archived: false };
  workspace.head.projects.push(project);
  updated.projectId = before.projectId = project.id;
  removeProject(workspace, project.id);
  expect(before.projectId).toBe(DEFAULT_PROJECT);
  expect(updated.projectId).toBe(DEFAULT_PROJECT);
  expect(before.route).toMatchObject({ routeId: summary.id, stepId: '97' });
});

test('大型原图树分段保存并受完整备份深度边界约束，异议角色与不安全内容拒绝保存', async () => {
  const nested = '<CDXML><page id="1">' + '<group>'.repeat(25) + '<fragment id="10"><n id="11"/></fragment>' +
    '</group>'.repeat(25) + '<t id="12"><s>' + '注'.repeat(3900) + '</s></t></page></CDXML>';
  const session = importFile(nested);
  const summary = summaryFor(session), data = fullBackupFixture(emptyArchive), workspace = initialWorkspace(data.reaction, when);
  workspace.head.routes = [summary];
  const backup = await encodeFullBackup({ ...data, workspace, routes: [encodeRouteEvidence(summary.id, session.snapshot())] });
  expect(await parseWorkbenchBackup(backup.json)).toMatchObject({ formatVersion: 9 });
  const bad = session.snapshot();
  bad.original.children[0]!.kind = 'script';
  expect(() => decodeRouteEvidence(encodeRouteEvidence(summary.id, bad), summary)).toThrow('路线证据');
});
