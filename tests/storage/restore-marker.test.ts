import { expect, test } from 'vitest';
import { validateRestoreMarker } from '../../src/storage/restore-marker';
import { fullBackupFixture } from './full-backup-fixtures';
import { serializeReactionDraft } from '../../src/storage/reaction-draft';

const fixture = fullBackupFixture();
const journalText = serializeReactionDraft(fixture.reaction);
const inventory = { schemaVersion: 1, inventoryRevision: 1 };
const marker = () => ({ journalText, layoutText: JSON.stringify({ version: 1, ...fixture.layout }),
  preferencesText: JSON.stringify({ version: 1, ...fixture.preferences }), inventoryRevision: 1 });
const validate = (value: unknown, meta: unknown = inventory, key: string | undefined = 'preferences') => validateRestoreMarker(value, journalText, meta, key);

test('既有完整标记保持原始文本，不重写配置或发明版本字段', () => {
  const m = marker();
  expect(validate(m)).toEqual({ journalText, layoutText: m.layoutText, preferencesText: m.preferencesText });
});
test('旧版标记不含侧栏，null布局表示保留当前配置', () => {
  expect(validate({ journalText, layoutText: null })).toEqual({ journalText, layoutText: null, preferencesText: null });
  expect(validate({ journalText, layoutText: marker().layoutText }, undefined, undefined).layoutText).toBe(marker().layoutText);
});
test.each([null, [], 1, true, 'marker', {}, { ...marker(), layoutText: undefined },
  { journalText }, { ...marker(), extra: true }, { ...marker(), version: 1 }, { ...marker(), version: 99 }, { ...marker(), schemaVersion: 2 },
  { journalText, layoutText: null, preferencesText: '{}' }, { ...marker(), journalText: '{}' },
  { ...marker(), inventoryRevision: 2 }, { ...marker(), inventoryRevision: 0 }, { ...marker(), inventoryRevision: NaN },
])('损坏或不支持的标记必须在写入前拒绝 %#', value => { expect(() => validate(value)).toThrow(); });

test.each(['{', 'null', '[]', 'true', '1', '"layout"', '{}',
  JSON.stringify({ version: 2, ...fixture.layout }),
  JSON.stringify({ version: 1, ...fixture.layout, extra: 1 }),
  JSON.stringify({ version: 1, ...fixture.layout, order: ['name'] }),
  JSON.stringify({ version: 1, ...fixture.layout, visible: { ...fixture.layout.visible, name: 'true' } }),
  JSON.stringify({ version: 1, ...fixture.layout, width: { ...fixture.layout.width, name: 0 } }),
])('布局语法/类型/版本/字段/数值均严格拒绝 %#', layoutText => {
  expect(() => validate({ ...marker(), layoutText })).toThrow(layoutText === '{' ? '布局配置JSON损坏' : undefined);
});
test.each(['{', 'null', '[]', 'false', '"preferences"', '{}',
  '{"version":2,"searchCollapsed":true}', '{"version":1,"searchCollapsed":"true"}',
  '{"version":1,"searchCollapsed":true,"unknown":1}', '{"version":1}',
])('侧栏语法/类型/版本/字段均严格拒绝 %#', preferencesText => {
  expect(() => validate({ ...marker(), preferencesText })).toThrow();
});
test('完整标记不能省略布局、侧栏键或库存版本关联', () => {
  expect(() => validate({ ...marker(), layoutText: null })).toThrow('缺少布局');
  expect(() => validateRestoreMarker(marker(), journalText, inventory)).toThrow('侧栏配置');
  for (const meta of [null, { schemaVersion: 2, inventoryRevision: 1 }, { schemaVersion: 1, inventoryRevision: 2 },
    { schemaVersion: 1, inventoryRevision: 1, unknown: 1 }]) expect(() => validate(marker(), meta)).toThrow('库存修订');
});
test('校验失败不改写或规范化损坏的原始标记，保全复核证据', () => {
  const m = { ...marker(), preferencesText: '{' }, before = JSON.stringify(m);
  expect(() => validate(m)).toThrow('侧栏配置JSON损坏');
  expect(JSON.stringify(m)).toBe(before);
});
