import { appendFields, button, node, value } from '../project-dialog';
import { displayNumber, optionalNumber } from '../tool-dialog';
import { reviewLabels, reviewState } from '../../structure-import/session';
import type { CatalogSelection, StructureImportSession } from '../../structure-import/session';

const sourceLabel = {
  graph: '图结构推导', user: '人工输入', 'builtin-catalog': '内置化合物库', 'custom-catalog': '自定义化合物库', 'v1.4-formula': 'v1.4 元素质量',
} as const;
const stereoLabel = { interpreted: '已读取部分或全部图示构型', ambiguous: '构型不完整或需复核', 'none-detected': '未检出立体标记', unavailable: '待核对' };
const identityLabel = { candidate: '结构身份候选', 'user-reviewed': '人工复核图示身份', withheld: '身份待核对' };

export type CommitFeedback = string | (() => string | { text: string; failure?: boolean });
export interface MaterialViewActions {
  commit(action: () => void, message: CommitFeedback): void;
  unsaved(): void;
  catalog(): Promise<readonly CatalogSelection[]>;
  revokeOnExit(url: string): void;
}

export function renderMaterial(session: StructureImportSession, id: string, actions: MaterialViewActions) {
  const { evidence, decision } = session.candidate(id);
  const effective = session.values(id);
  const drawing = session.document.drawing.find(page => page.id === evidence.page)?.structures.find(item => item.id === id);
  const view = node('div');
  view.className = 'structure-material';
  view.append(node('h3', effective.name), node('p', '对象 ' + id + ' · ' + reviewLabels[reviewState(evidence)]));
  if (evidence.svg) {
    const image = node('img');
    const url = URL.createObjectURL(new Blob([evidence.svg], { type: 'image/svg+xml' }));
    actions.revokeOnExit(url);
    image.src = url;
    image.alt = '引擎重绘的结构';
    const figure = node('figure');
    figure.append(image, node('figcaption', '引擎重绘 · ' + session.document.engine.name + ' ' + session.document.engine.version));
    view.append(figure);
  } else {
    const placeholder = node('p', '结构占位。可参照左侧原图、对象编号及原文件补充组成或计量值。');
    placeholder.className = 'structure-hint'; view.append(placeholder);
  }

  const display = node('dl');
  const metric = (label: string, text: string) => { const div = node('div'); div.append(node('dt', label), node('dd', text)); display.append(div); };
  const withSource = (text: string, source: keyof typeof sourceLabel | null) => source ? text + ' · ' + sourceLabel[source] : text;
  metric('分子式', withSource(effective.formula ?? '待核对', effective.formulaSource));
  metric('平均摩尔质量', withSource(displayNumber(effective.average, 'g/mol'), effective.averageSource));
  metric('单同位素质量', displayNumber(effective.exact, 'Da'));
  metric('形式电荷', evidence.charge === null ? '待核对' : String(evidence.charge) + (evidence.formalCharges.length
    ? '（' + evidence.formalCharges.map(item => item.element + (item.charge > 0 ? '+' : '') + item.charge).join('、') + '）' : ''));
  const isotopes = effective.formula?.match(/\[\d+[A-Z][a-z]?\]\d*/gu) ?? [];
  metric('同位素', isotopes.length ? isotopes.join('、') : effective.formula ? '未标注' : '待核对');
  const formCaption = Object.values(effective.form).filter(Boolean).join(' · ') || '图示形态';
  metric('实际形态', formCaption + (decision.review.form === 'confirmed' ? ' · 已确认' : ' · 待核对'));
  metric('立体化学', stereoLabel[evidence.stereoStatus]);
  metric('身份', identityLabel[decision.review.identity]);
  view.append(display);

  const hasHardBlock = Boolean(effective.conflict || effective.average === null || (!effective.formula && !decision.correction?.massOnly));
  const isReady = !decision.excluded && !hasHardBlock
    && decision.review.composition !== 'pending' && decision.review.mass === 'confirmed' && decision.review.form === 'confirmed';

  const diagnostics = node('ul');
  diagnostics.className = hasHardBlock ? 'structure-diagnostics is-error' : 'structure-diagnostics';
  for (const warning of [effective.conflict, ...evidence.issues, ...evidence.representation?.notices ?? []].filter(Boolean)) {
    diagnostics.append(node('li', warning!));
  }
  if (hasHardBlock && !diagnostics.childNodes.length) {
    diagnostics.append(node('li', '缺少可用的分子式或平均摩尔质量，请补全修正或关联化合物库。'));
  }
  if (diagnostics.childNodes.length) view.append(diagnostics);

  const original = node('details');
  original.append(node('summary', '原始证据与转换范围'),
    node('p', 'CDXML 图推导 ' + (evidence.formula ?? '待核对') + ' · 文件分子式声明 ' + (evidence.declaredFormula ?? '无')),
    node('p', '原始文字及缩写 ' + (drawing?.labels.join('、') || '无可读文字')),
    node('p', '图示平均摩尔质量 ' + displayNumber(evidence.average, 'g/mol')),
    node('p', evidence.representation?.molV3000 ? 'MOL V3000 通过本引擎往返比较。' : 'MOL V3000 暂无可用表示。'),
    node('p', '结构编码 ' + (evidence.identity ?? '留空')));
  if (decision.catalog) original.append(node('p', sourceLabel[decision.catalog.origin] + ' · ' + decision.catalog.compound.preferredName + ' · '
    + decision.catalog.compound.dataSources.map(source => source.reference).join(' / ')));
  if (decision.correction?.reference) original.append(node('p', '人工修正备注 ' + decision.correction.reference));
  original.open = Boolean(evidence.representation?.notices.length);
  view.append(original);

  const checkbox = (key: string, label: string, checked: boolean, disabled = false) => {
    const row = node('label', label), input = node('input');
    input.type = 'checkbox'; input.name = key; input.checked = checked; input.disabled = disabled;
    row.prepend(input); return row;
  };
  if (decision.excluded) {
    const excludedNote = node('p', '当前对象已标记为暂不参与计算。');
    excludedNote.className = 'structure-hint';
    view.append(excludedNote);
  } else if (hasHardBlock) {
    const blockNote = node('p', '此结构存在冲突或识别缺失，请先在下方补全修正或关联化合物库后方可用于计算。');
    blockNote.className = 'structure-block-note';
    view.append(blockNote);
  } else if (!isReady) {
    const reviewBar = node('div');
    reviewBar.className = 'structure-controls';
    const confirmOne = button('确认可用于计量', () => actions.commit(() => session.confirmMaterial(id, {
      composition: true, mass: true, form: true, identity: decision.review.identity === 'user-reviewed',
    }), '已确认该结构可用于计量。'));
    confirmOne.className = 'btn btn--primary btn--small';
    reviewBar.append(confirmOne);
    view.append(reviewBar);
  } else {
    const readyNote = node('p', '已就绪 · 可直接用于步骤投料与产率计算');
    readyNote.className = 'structure-ready';
    view.append(readyNote);
  }

  const correction = node('details'), form = node('form'), saved = decision.correction;
  form.setAttribute('aria-label', '化合物修正');
  const fields = node('div');
  fields.className = 'structure-fields';
  appendFields(fields, [
    { key: 'name', label: '显示名称', value: saved?.name ?? '' },
    { key: 'formula', label: '手动分子式', value: saved?.formula ?? '' },
    { key: 'mass', label: '手动平均摩尔质量 (g/mol)', kind: 'number', value: String(saved?.mass ?? '') },
    { key: 'salt', label: '实际盐型', value: saved?.form.salt ?? '' },
    { key: 'hydrate', label: '水合物', value: saved?.form.hydrate ?? '' },
    { key: 'solvate', label: '溶剂化物', value: saved?.form.solvate ?? '' },
    { key: 'reference', label: '修正备注（选填）', value: saved?.reference ?? '' },
  ]);
  const save = node('button', '保存修正');
  save.type = 'submit'; save.className = 'btn btn--primary btn--small';
  const controls = node('div'); controls.className = 'structure-controls';
  controls.append(save, button('撤销临时修正', () => actions.commit(() => session.undo(id), '已恢复原始导入状态。')));
  form.append(fields, checkbox('massOnly', '仅有可靠质量依据，组成暂留空', saved?.massOnly === true), controls);
  form.oninput = actions.unsaved;
  form.onsubmit = event => {
    event.preventDefault();
    const data = new FormData(form);
    actions.commit(() => session.correct(id, { name: value(data, 'name'), formula: value(data, 'formula'),
      mass: optionalNumber(data, 'mass', '平均摩尔质量') ?? null, reference: value(data, 'reference'), massOnly: data.has('massOnly'),
      form: { salt: value(data, 'salt'), hydrate: value(data, 'hydrate'), solvate: value(data, 'solvate') } }), () => {
      const after = session.values(id);
      if (after.conflict) return { text: after.conflict, failure: true };
      if (after.average === null) return { text: '已保存修正，但仍缺少可用平均摩尔质量，请补全分子式或手动质量。', failure: true };
      return { text: '已保存修正并确认可用于计量。' };
    });
  };
  correction.append(node('summary', '人工补全与修正'), form);
  correction.open = Boolean(saved || hasHardBlock);
  view.append(correction);
  view.append(catalogPicker(session, id, actions),
    button(decision.excluded ? '恢复参与计算候选' : '标记暂不参与计算', () => actions.commit(
      () => session.exclude(id, !decision.excluded), decision.excluded ? '已恢复参与计算候选。' : '当前对象已排除。')));
  return view;
}

function catalogPicker(session: StructureImportSession, id: string, actions: MaterialViewActions) {
  const wrapper = node('details'), host = node('div'), status = node('p');
  status.setAttribute('role', 'status');
  let loaded = false;
  wrapper.append(node('summary', '关联现有化合物候选'), status, host);
  if (session.candidate(id).decision.catalog) {
    host.append(button('取消库候选关联', () => actions.commit(() => session.selectCatalog(id, null), '已取消库候选关联。')));
  }
  wrapper.ontoggle = async () => {
    if (!wrapper.open || loaded) return;
    loaded = true;
    status.textContent = '正在读取本地化合物库…';
    try {
      const entries = await actions.catalog();
      if (!wrapper.isConnected) return;
      const input = node('input'), list = node('datalist'), label = node('label', '从库选择名称、CAS 或 ID');
      const details = node('p');
      list.id = 'structure-catalog-' + crypto.randomUUID(); input.setAttribute('list', list.id);
      const choices = new Map(entries.map(entry => {
        const compound = entry.compound;
        return [[compound.preferredName, compound.cas, compound.compoundId].filter(Boolean).join(' · '), entry] as const;
      }));
      for (const name of choices.keys()) list.append(new Option(name));
      label.append(input);
      const selected = () => choices.get(input.value) ?? entries.find(item => [item.compound.cas, item.compound.compoundId].includes(input.value));
      const confirm = button('确认关联所选库候选', () => {
        const entry = selected();
        if (!entry) { status.textContent = '请先选择一个明确的库候选。'; return; }
        actions.commit(() => session.selectCatalog(id, entry), () => {
          const after = session.values(id);
          if (after.conflict) return { text: after.conflict, failure: true };
          if (after.average === null) return { text: '已关联库候选，但仍缺少可用平均摩尔质量，请补全修正。', failure: true };
          return { text: '已关联库候选并确认可用于计量。' };
        });
      });
      confirm.disabled = true;
      input.oninput = () => {
        const entry = selected();
        confirm.disabled = !entry;
        details.textContent = entry ? [sourceLabel[entry.origin], entry.compound.preferredName,
          entry.compound.molecularFormula, displayNumber(entry.compound.averageMolarMass?.value, 'g/mol')].filter(Boolean).join(' · ') : '';
      };
      host.append(label, list, details, confirm);
      status.textContent = entries.length ? '' : '本地没有可用库记录。';
    } catch {
      status.textContent = '化合物库读取失败，可关闭后重新打开。';
      loaded = false;
    }
  };
  return wrapper;
}
