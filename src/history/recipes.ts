import { quantity, ratio } from '../calculator/quantities';
import { mixVolumes } from '../calculator/solution-tools';
import { exact } from './reaction-plan';

export const recipeMethods = { ratio: '按基准比例', fixed: '固定用量', makeup: '定容至目标体积', manual: '单独调整' } as const;
export interface RecipeComponent {
  name: string;
  amount: number;
  unit: string;
  method: keyof typeof recipeMethods;
}
export interface Recipe {
  id: string;
  name: string;
  category: string;
  tags: string;
  description: string;
  source: string;
  notes: string;
  basis: { value: number; unit: 'mL' | 'g' };
  components: RecipeComponent[];
  favorite: boolean;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface RecipeUse { recipe: Recipe; target: number; associatedAt: string }
const text = (x: unknown, limit: number, required = false): x is string =>
  typeof x === 'string' && x.length <= limit && (!required || x.trim().length !== 0);
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0;
const timestamp = (x: unknown): x is string => typeof x === 'string' && Number.isFinite(Date.parse(x)) && new Date(x).toISOString() === x;
const validId = (id: unknown) => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id);

function validComponent(x: unknown): x is RecipeComponent {
  return exact(x, ['name', 'amount', 'unit', 'method']) && text(x.name, 160, true) && text(x.unit, 32, true)
    && positive(x.amount) && typeof x.method === 'string' && Object.hasOwn(recipeMethods, x.method);
}
export function validRecipe(x: unknown): x is Recipe {
  if (!exact(x, ['id', 'name', 'category', 'tags', 'description', 'source', 'notes', 'basis', 'components', 'favorite', 'archived', 'createdAt', 'updatedAt'])
    || !validId(x.id) || !text(x.name, 160, true) || !text(x.category, 160) || !text(x.tags, 1024)
    || !text(x.description, 8192) || !text(x.source, 1024) || !text(x.notes, 8192)
    || !exact(x.basis, ['value', 'unit']) || !positive(x.basis.value) || (x.basis.unit !== 'g' && x.basis.unit !== 'mL')
    || !Array.isArray(x.components) || !x.components.length || x.components.length > 100 || !x.components.every(validComponent)
    || typeof x.favorite !== 'boolean' || typeof x.archived !== 'boolean' || !timestamp(x.createdAt) || !timestamp(x.updatedAt)
    || x.createdAt > x.updatedAt) return false;
  const makeup = (x.components as RecipeComponent[]).filter(c => c.method === 'makeup');
  return makeup.length === 0 || makeup.length === 1 && x.basis.unit === 'mL' && makeup[0]!.unit === 'mL' && makeup[0]!.amount === x.basis.value;
}
export function validRecipeUses(x: unknown): x is RecipeUse[] {
  return Array.isArray(x) && x.length <= 100 && x.every(use => exact(use, ['recipe', 'target', 'associatedAt'])
    && validRecipe(use.recipe) && positive(use.target) && timestamp(use.associatedAt));
}

export function scaleRecipe(recipe: Recipe, target: number) {
  if (!validRecipe(recipe)) throw new Error('配方字段或组分无效，定容组分最多一个且其原始体积须等于基准体积');
  quantity(target, '目标配制规模');
  const allVolumes = recipe.basis.unit === 'mL' && recipe.components.length >= 2
    && recipe.components.every(c => c.method === 'ratio' && c.unit === 'mL');
  const sum = allVolumes ? recipe.components.reduce((total, c) => total + c.amount, 0) : 0;
  if (allVolumes && Number.isFinite(sum) && Math.abs(sum - recipe.basis.value) / recipe.basis.value <= 8 * Number.EPSILON) {
    const volumes = mixVolumes(target, recipe.components.map(c => ({ name: c.name, part: c.amount })), false);
    return recipe.components.map((c, i) => ({ ...c, scaled: volumes[i]!.volumeMl }));
  }
  return recipe.components.map(c => ({
    ...c, scaled: c.method === 'manual' ? null : c.method === 'fixed' ? c.amount
      : c.method === 'makeup' ? target : ratio([c.amount, target], [recipe.basis.value]),
  }));
}
