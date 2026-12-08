import { recipeMethods, scaleRecipe, validRecipe, type Recipe, type RecipeComponent } from '../history/recipes';
import type { WorkspaceSnapshot } from '../history/workspace';
import { appendFields, button, formDialog, node, value, type Field } from './project-dialog';
import { displayNumber as show, numeric, pick, requiredNumber } from './tool-dialog';

interface Actions {
  blocked: () => boolean;
  current: () => WorkspaceSnapshot | null;
  mutate: (update: (snapshot: WorkspaceSnapshot) => void) => Promise<void>;
}
const formatMethods = Object.entries(recipeMethods);

async function recipeForm(old: Recipe | undefined, copy = false): Promise<Recipe | null> {
  const now = new Date().toISOString();
  let result: Recipe | null = null;
  const name = old ? old.name + (copy ? ' 副本' : '') : '';
  const fields: Field[] = [
    { key: 'name', label: '配方名称', value: name }, { key: 'category', label: '分类', value: old?.category ?? '' },
    { key: 'tags', label: '标签（由逗号分隔）', value: old?.tags ?? '' },
    { key: 'source', label: '参考来源', value: old?.source ?? '' },
    { key: 'description', label: '描述', kind: 'textarea', value: old?.description ?? '' },
    { key: 'notes', label: '配制备注（溶解、混合或定容步骤）', kind: 'textarea', value: old?.notes ?? '' },
    numeric('basis', '配制基准数值', old?.basis.value ?? ''),
    pick('unit', '配制基准口径', [['mL', '体积 mL'], ['g', '总质量 g']], old?.basis.unit),
  ];
  const keys = new Set<number>();
  let sequence = 0;
  await formDialog(copy ? '复制实验配方' : old ? '编辑实验配方' : '新建实验配方', fields, '保存配方',
    '选择每个组分的配制口径。定容成分的原始标注体积采用基准体积。',
    false, form => {
      const components: RecipeComponent[] = [...keys].map(key => ({
        name: value(form, 'name:' + key).trim(), amount: requiredNumber(form, 'amount:' + key, '组分用量'),
        unit: value(form, 'unit:' + key).trim(), method: value(form, 'method:' + key) as RecipeComponent['method'],
      }));
      const item: Recipe = { id: !copy && old ? old.id : crypto.randomUUID(), name: value(form, 'name').trim(),
        category: value(form, 'category').trim(), tags: value(form, 'tags').trim(), description: value(form, 'description'),
        source: value(form, 'source').trim(), notes: value(form, 'notes'),
        basis: { value: requiredNumber(form, 'basis', '配制基准'), unit: value(form, 'unit') === 'g' ? 'g' : 'mL' },
        components, favorite: !copy && old ? old.favorite : false, archived: !copy && old ? old.archived : false,
        createdAt: !copy && old ? old.createdAt : now, updatedAt: new Date().toISOString() };
      if (!validRecipe(item)) throw new Error('请检查名称、基准、组分及单位。定容只允许一个 mL 组分，填写与基准相同的 mL 数值。');
      result = item;
    }, form => {
      const list = node('div');
      const add = (component?: RecipeComponent) => {
        if (keys.size >= 100) return;
        const key = ++sequence;
        keys.add(key);
        const group = node('fieldset');
        group.className = 'chem-recipe-component';
        group.append(node('legend', '配方组分'));
        appendFields(group, [
          { key: 'name:' + key, label: '组分名称', value: component?.name ?? '' },
          numeric('amount:' + key, '基准用量', component?.amount ?? ''),
          { key: 'unit:' + key, label: '组分单位', value: component?.unit ?? 'mL' },
          pick('method:' + key, '组分配制口径', formatMethods, component?.method),
        ]);
        group.append(button('移除组分', () => { if (keys.size > 1) { keys.delete(key); group.remove(); } }));
        list.append(group);
      };
      for (const component of old?.components ?? []) add(component);
      if (!keys.size) add();
      form.append(list, button('添加组分', () => add()));
    });
  return result;
}

export function openRecipeBook(actions: Actions, exit: () => void) {
  const dialog = node('dialog'), head = node('header'), headLeft = node('div'), headActions = node('div');
  const body = node('div'), split = node('div'), leftPane = node('div'), listHead = node('div'), checkRow = node('div');
  const list = node('ul'), detail = node('section'), foot = node('footer'), footActions = node('div'), status = node('p');
  const search = node('input'), searchLabel = node('label', '搜索配方'), heading = node('h2', '实验配方');
  const archivedControl = node('input'), archivedLabel = node('label', '显示归档');
  const favoriteControl = node('input'), favoriteLabel = node('label', '仅收藏');
  archivedControl.type = favoriteControl.type = 'checkbox';
  search.type = 'search';
  search.className = 'ls-search-input ls-search-input--plain';
  search.placeholder = '按名称、分类、标签筛选…';
  searchLabel.className = 'ls-field';
  searchLabel.append(search);
  archivedLabel.className = 'ls-check-inline';
  favoriteLabel.className = 'ls-check-inline';
  archivedLabel.prepend(archivedControl);
  favoriteLabel.prepend(favoriteControl);

  dialog.className = 'ls-dialog ls-dialog--xl project-editor chem-tool';
  dialog.setAttribute('aria-label', '实验配方');
  head.className = 'ls-dialog-head';
  headLeft.className = 'ls-dialog-head-left';
  heading.className = 'ls-dialog-title';
  headLeft.append(heading);
  headActions.className = 'ls-dialog-head-actions';
  head.append(headLeft, headActions);

  body.className = 'ls-dialog-body ls-dialog-body--split';
  split.className = 'ls-split';
  leftPane.className = 'ls-split-list';
  listHead.className = 'ls-list-head';
  checkRow.className = 'ls-list-subrow';
  checkRow.append(favoriteLabel, archivedLabel);
  listHead.append(searchLabel, checkRow);
  list.className = 'ls-card-list chem-recipe-list';
  leftPane.append(listHead, list);

  detail.className = 'ls-split-detail ls-recipe-detail';
  split.append(leftPane, detail);
  body.append(split);

  foot.className = 'ls-dialog-foot';
  status.className = 'ls-dialog-status';
  status.setAttribute('role', 'status');
  footActions.className = 'ls-dialog-foot-actions';
  footActions.append(button('关闭', () => dialog.close()));
  foot.append(status, footActions);

  let selected: string | undefined, working = false;
  const targets = new Map<string, string>();
  const run = (fn: () => Promise<void>) => {
    if (working) return;
    working = true;
    void fn().catch(e => { status.textContent = e instanceof Error ? e.message : String(e); })
      .finally(() => { working = false; render(); });
  };
  async function changeRecipe(next: Recipe, previous?: Recipe) {
    if (actions.blocked()) throw new Error('当前为只读工作区');
    await actions.mutate(workspace => {
      const list = workspace.head.recipes ??= [];
      const index = list.findIndex(r => r.id === next.id);
      if (previous && (index < 0 || list[index]?.updatedAt !== previous.updatedAt)) throw new Error('配方已变更，请重新打开');
      if (index < 0) list.push(next);
      else list[index] = next;
    });
    selected = next.id;
    status.textContent = '已保存配方';
  }
  const editable = (label: string, fn: () => Promise<void>) => {
    const control = button(label, () => run(fn));
    control.disabled = actions.blocked();
    return control;
  };
  const createBtn = editable('新建配方', async () => { const item = await recipeForm(undefined); if (item) await changeRecipe(item); });
  createBtn.className = 'btn btn--primary btn--small';
  headActions.append(createBtn);
  dialog.append(head, body, foot);
  search.oninput = favoriteControl.onchange = archivedControl.onchange = () => render();
  function render() {
    const snapshot = actions.current();
    const query = search.value.trim().normalize('NFKC').toLowerCase();
    const items = (snapshot?.head.recipes ?? []).filter(r => (archivedControl.checked || !r.archived)
      && (!favoriteControl.checked || r.favorite) && [r.name, r.category, r.tags, r.description].some(v => v.normalize('NFKC').toLowerCase().includes(query)))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite) || b.updatedAt.localeCompare(a.updatedAt));
    list.replaceChildren(); detail.replaceChildren();
    for (const recipe of items) {
      const li = node('li');
      li.className = 'ls-card-item';
      const select = button([recipe.name, recipe.category, recipe.archived ? '已归档' : ''].filter(Boolean).join(' · '), () => {
        selected = recipe.id; status.textContent = ''; render();
      });
      select.className = 'ls-card-btn ls-recipe-card-btn';
      select.setAttribute('aria-pressed', String(selected === recipe.id));
      li.append(select); list.append(li);
    }
    if (!items.length) {
      const emptyLi = node('li', query ? '没有匹配的配方' : '暂无配方');
      emptyLi.className = 'ls-list-note';
      list.append(emptyLi);
    }
    const recipe = items.find(r => r.id === selected);
    if (!recipe) {
      const hint = node('p', items.length ? '从左侧选择一个配方查看配制明细与按规模缩放。' : '点击右上角「新建配方」创建第一个常用配方。');
      hint.className = 'empty-note';
      detail.append(hint);
      return;
    }
    const toolbar = node('div'), target = node('input'), label = node('label', '目标配制规模（' + recipe.basis.unit + '）');
    const output = node('output'); output.className = 'chem-tool-result';
    target.type = 'number'; target.min = '0'; target.step = 'any'; target.value = targets.get(recipe.id) ?? String(recipe.basis.value);
    label.className = 'ls-field ls-recipe-scale-field';
    label.append(target); toolbar.className = 'project-toolbar ls-recipe-actions';
    const scale = () => scaleRecipe(recipe, target.valueAsNumber);
    const rows = () => scale().map(c => [c.name, c.scaled, c.unit, recipeMethods[c.method]]);
    const trace = () => [recipe.name, '基准 ' + show(recipe.basis.value, recipe.basis.unit) + ' → 目标 ' + show(target.valueAsNumber, recipe.basis.unit),
      ...scale().map(c => c.name + ' · ' + (c.scaled === null ? '单独调整，原用量 ' + show(c.amount, c.unit)
        : recipeMethods[c.method] + ' ' + show(c.scaled, c.unit))), recipe.notes].filter(Boolean).join('\n');
    function calculate() {
      try { output.textContent = trace(); }
      catch (error) { output.textContent = error instanceof Error ? error.message : String(error); }
    }
    target.oninput = () => { targets.set(recipe.id, target.value); calculate(); };
    toolbar.append(editable('编辑配方', async () => { const next = await recipeForm(recipe); if (next) await changeRecipe(next, recipe); }),
      editable('复制配方', async () => { const next = await recipeForm(recipe, true); if (next) await changeRecipe(next); }),
      editable(recipe.favorite ? '取消收藏' : '收藏配方', () => changeRecipe({ ...recipe, favorite: !recipe.favorite, updatedAt: new Date().toISOString() }, recipe)),
      editable(recipe.archived ? '恢复归档' : '归档配方', () => changeRecipe({ ...recipe, archived: !recipe.archived, updatedAt: new Date().toISOString() }, recipe)),
      button('复制配制结果', () => void Promise.resolve().then(trace).then(text => navigator.clipboard.writeText(text)).then(() => { status.textContent = '已复制配制结果'; })
        .catch(e => { status.textContent = String(e); })),
      button('导出配方', () => {
        void import('../history/xlsx-export').then(x => x.downloadTable(recipe.name,
          [[recipe.name, recipe.category, recipe.tags], ['参考来源', recipe.source], ['描述', recipe.description], ['配制备注', recipe.notes],
            ['原始基准', recipe.basis.value, recipe.basis.unit], ['目标配制规模', target.valueAsNumber, recipe.basis.unit],
            ['组分', '放大后的用量', '单位', '口径'], ...rows()], 6)).catch(e => { status.textContent = String(e); });
      }),
      editable('关联到反应…', async () => {
        const summary = trace(), targetAmount = target.valueAsNumber;
        const choices: [string, string][] = (actions.current()?.records ?? []).filter(row => !row.archived)
          .map(row => [row.id, row.draft.reactionName]);
        if (!choices.length) throw new Error('没有可关联的未归档反应');
        const select = await formDialog('选择关联反应', [pick('id', '目标反应', choices, actions.current()?.head.activeId)], '查看关联内容');
        if (!select) return;
        const id = value(select, 'id'), before = actions.current()?.records.find(r => r.id === id);
        if (!before) throw new Error('反应已不存在');
        const original = before.experiment.recipeUses?.map(use => use.recipe.name + ' ' + use.target + ' ' + use.recipe.basis.unit).join('；') || '空白';
        if (!await formDialog('确认关联配方快照', [], '确认关联', before.draft.reactionName + '\n原先关联：' + original + '\n新增：\n' + summary)) return;
        await actions.mutate(workspace => {
          const record = workspace.records.find(r => r.id === id && !r.archived);
          if (!record || JSON.stringify(record.experiment.recipeUses) !== JSON.stringify(before.experiment.recipeUses))
            throw new Error('目标关联已变化，请重新确认');
          const uses = record.experiment.recipeUses ??= [];
          if (uses.length >= 100) throw new Error('本反应关联配方数量已达到上限');
          const now = new Date().toISOString();
          uses.push({ recipe: structuredClone(recipe), target: targetAmount, associatedAt: now });
          record.modifiedAt = now;
        });
        status.textContent = '已保存到目标反应';
      }));
    const headerCard = node('div');
    headerCard.className = 'ls-form-card';
    const titleEl = node('h3', recipe.name);
    titleEl.className = 'cat-detail-name';
    headerCard.append(titleEl);
    if (recipe.description) {
      const descEl = node('p', recipe.description);
      descEl.className = 'cat-detail-sub';
      headerCard.append(descEl);
    }
    if (recipe.source) {
      const srcEl = node('p', '来源 · ' + recipe.source);
      srcEl.className = 'cat-detail-sub';
      headerCard.append(srcEl);
    }
    headerCard.append(toolbar);
    const scaleCard = node('div');
    scaleCard.className = 'ls-form-card';
    scaleCard.append(label, output);
    detail.append(headerCard, scaleCard);
    calculate();
  }
  dialog.addEventListener('close', () => { dialog.remove(); exit(); }, { once: true });
  document.body.append(dialog); render(); dialog.showModal();
}
