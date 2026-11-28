import { describe, expect, it } from 'vitest';
import { reactionConcentration } from '../../src/calculator/reaction-concentration';
import { scaleRecipe, validRecipe, type Recipe } from '../../src/history/recipes';
import { initialWorkspace } from '../../src/history/workspace';
import type { ReactionConcentrationPlan } from '../../src/history/reaction-plan';
import { reusableExperiment } from '../../src/history/experiment';
import { parseWorkspace } from '../../src/storage/workspace-validation';
import { parseReactionDraft } from '../../src/storage/reaction-draft';
import { encodeFullBackup, parseWorkbenchBackup } from '../../src/storage/full-backup';
import { plannedReactionConcentration } from '../../src/ui/plan-concentration';
import { copyPlanDraft } from '../../src/ui/reaction-copy';
import { emptyArchive, fullBackupFixture } from '../storage/full-backup-fixtures';

const now = '2026-11-28T01:00:00.000Z';
const recipe: Recipe = {
  id: 'synthetic-recipe', name: '合成配方', category: '测试', tags: '合成夹具', source: '独立构造',
  description: '', notes: '混合并定容', basis: { value: 10, unit: 'mL' }, createdAt: now, updatedAt: now,
  favorite: false, archived: false,
  components: [
    { name: '组分 A', amount: 3, unit: 'mL', method: 'ratio' },
    { name: '组分 B', amount: 2, unit: 'mg', method: 'fixed' },
    { name: '组分 C', amount: 10, unit: 'mL', method: 'makeup' },
    { name: '组分 D', amount: 1, unit: 'mL', method: 'manual' },
  ],
};

describe('实验配方', () => {
  it('采用各组分各自口径缩放，定容量为最终体积', () => {
    expect(scaleRecipe(recipe, 20).map(x => x.scaled)).toEqual([6, 2, 20, null]);
    expect(scaleRecipe({ ...recipe, basis: { value: 100, unit: 'g' }, components: recipe.components.slice(0, 2) }, 200)
      .map(x => x.scaled)).toEqual([6, 2]);
  });
  it('体积预混配方采用相同体积比例核心', () => {
    expect(scaleRecipe({ ...recipe, components: [recipe.components[0]!, { name: '组分 E', amount: 7, unit: 'mL', method: 'ratio' }] }, 30)
      .map(row => row.scaled)).toEqual([9, 21]);
  });
  it.each([0, -1, NaN, Infinity])('拒绝无效目标 %s', target => expect(() => scaleRecipe(recipe, target)).toThrow());
  it('拒绝重复定容与不明确的定容口径', () => {
    expect(validRecipe({ ...recipe, components: [...recipe.components, recipe.components[2]] })).toBe(false);
    expect(validRecipe({ ...recipe, basis: { value: 20, unit: 'mL' } })).toBe(false);
    expect(validRecipe({ ...recipe, basis: { value: 10, unit: 'g' } })).toBe(false);
  });
  it('全局配方与关联快照独立，备份恢复保留两份数据', async () => {
    const fixture = fullBackupFixture(emptyArchive), workspace = initialWorkspace(fixture.reaction, now);
    workspace.head.recipes = [structuredClone(recipe)];
    const configured = { recipe: structuredClone(recipe), target: 20, associatedAt: now };
    workspace.records[0]!.experiment.recipeUses = [configured];
    workspace.head.recipes[0]!.name = '更新后的合成配方';
    const backup = await encodeFullBackup({ ...fixture, workspace });
    const result = await parseWorkbenchBackup(backup.json);
    if (!('kind' in result)) throw new Error('未获得完整备份');
    expect(result.formatVersion).toBe(7);
    expect(result.data.workspace?.head.recipes?.[0]?.name).toBe('更新后的合成配方');
    expect(result.data.workspace?.records[0]?.experiment.recipeUses).toEqual([configured]);
    const copied = reusableExperiment(workspace.records[0]!.experiment);
    expect(copied.recipeUses).toEqual([configured]);
    expect(copied.recipeUses).not.toBe(workspace.records[0]!.experiment.recipeUses);
    workspace.head.recipes.push(recipe);
    expect(() => parseWorkspace(workspace)).toThrow();
  });
});

describe('反应浓度计划', () => {
  const draft = fullBackupFixture(emptyArchive).reaction;
  const ref = draft.reagents[0]!;
  const target: ReactionConcentrationPlan = { referenceRowId: ref.id, basis: 'final', kind: 'molar', value: 0.2, liquidRowIds: [ref.id] };
  it('最终体积、文献体积与补加量各有独立口径', () => {
    expect(reactionConcentration(2, target, [1, 2.5])).toEqual({
      molar: 0.2, volumeMl: 10, liquidMl: 3.5, supplementMl: 6.5, tooSmall: false,
    });
    expect(reactionConcentration(2, { basis: 'solvent', kind: 'volume', value: 5 })).toMatchObject({ molar: 0.4, volumeMl: 5, supplementMl: null });
    expect(() => reactionConcentration(2, { basis: 'solvent', kind: 'volume', value: 5 }, [1])).toThrow();
    expect(reactionConcentration(2, { basis: 'final', kind: 'volume', value: 2 }, [3])).toMatchObject({ tooSmall: true, supplementMl: null });
    expect(reactionConcentration(2, { basis: 'final', kind: 'volume', value: 3 }, [3])).toMatchObject({ tooSmall: false, supplementMl: 0 });
  });
  it('使用计划商品溶液体积，规模调整只影响计划量', () => {
    const row = { ...ref, mw: 100, eq: 1, mode: 'volume' as const, actualVolumeUL: 1000,
      solution: { unit: 'mol/L' as const, concentration: 2, density: null, source: '合成规格' } };
    const plan = { baseline: { unit: 'mmol' as const, value: 2 }, fixed: [], concentration: target };
    const result = plannedReactionConcentration([row], ref.id, plan, target);
    expect(result).toMatchObject({ reactionMmol: 2, volumeMl: 10, liquidMl: 1, supplementMl: 9 });
    expect(result.liquidEntries[0]?.kind).toBe('solution');
    const larger = { ...plan, baseline: { ...plan.baseline, value: 4 } };
    expect(plannedReactionConcentration([row], ref.id, larger, target)).toMatchObject({ reactionMmol: 4, volumeMl: 20, liquidMl: 2, supplementMl: 18 });
    expect(row.actualVolumeUL).toBe(1000);
    const original = { ...draft, schemaVersion: 4 as const, plan, reagents: [row] };
    expect(parseReactionDraft(original)).toEqual(original);
    expect(copyPlanDraft(original)).toMatchObject({ plan, reagents: [{ actualVolumeUL: null }] });
    expect(() => parseReactionDraft({ ...original, schemaVersion: 3 })).toThrow();
    expect(() => parseReactionDraft({ ...original, plan: { ...plan, concentration: { ...target, referenceRowId: 'missing' } } })).toThrow();
  });
  it('缺少液体体积时保留目标计算，补充量不可用', () => {
    const row = { ...ref, eq: 1, mw: 100, density: null, mode: 'mass' as const };
    const plan = { baseline: { unit: 'mmol' as const, value: 2 }, fixed: [] };
    expect(plannedReactionConcentration([row], ref.id, plan, target)).toMatchObject({
      volumeMl: 10, missing: [row.name], liquidMl: null, supplementMl: null,
    });
  });
});
