import './style.css';
import { maxFileBytes } from '../../structure-import/limits';
import { stepMaterials } from '../../structure-import/route-experiment';
import { quantitativeRole, reviewLabels, reviewState, StructureImportSession } from '../../structure-import/session';
import type { CatalogSelection, StepDecision } from '../../structure-import/session';
import type { ImportResponse } from '../../structure-import/document';
import { button, node } from '../project-dialog';
import { createOriginalViewport } from './canvas';
import { renderMaterial, type CommitFeedback } from './material-view';
import { renderStep } from './step-view';
import { routeStepActions, type RouteEditorStart } from './route-actions';
import type { ReactionRecord } from '../../history/workspace';

type Selection = { kind: 'structure' | 'step'; id: string } | null;
const allPages = '';
const statesList = Object.entries(reviewLabels);

export function openStructureImport(loadCatalog: () => Promise<readonly CatalogSelection[]>, options?: RouteEditorStart) {
  const dialog = node('dialog'), title = node('h2', '合成路线'), header = node('header'), bar = node('div');
  const editor = options?.editor;
  const meta = node('p'), status = node('p'), intro = node('p', editor
    ? '导入 ChemDraw CDXML，核对结构与反应步骤。保存后可在项目中复用。' : '导入 ChemDraw CDXML，核对结构与反应步骤。修正和计算仅在本次会话中保留。');
  const routeForm = node('form'), routeName = node('input'), routeProject = node('select'), routeState = node('small');
  routeForm.className = 'structure-route-form';
  const saveRouteButton = node('button', '保存路线');
  saveRouteButton.className = 'btn btn--primary btn--small'; saveRouteButton.type = 'submit';
  const nameLabel = node('label', '路线名称'), projectLabel = node('label', '所属项目');
  routeName.maxLength = 160; routeName.required = true;
  nameLabel.append(routeName); projectLabel.append(routeProject);
  routeForm.append(nameLabel, projectLabel, saveRouteButton, routeState);
  routeForm.hidden = true;
  const workspace = node('div'), nav = node('nav'), preview = node('section'), inspector = node('aside');
  const file = node('input'), fileLabel = node('label', '选择 CDXML 文件'), drop = node('div');
  const pages = node('select'), filter = node('select'), structures = node('ul'), steps = node('ul'), repeats = node('p');
  const viewport = createOriginalViewport(id => select({ kind: 'structure', id }));
  let session: StructureImportSession | null = null, selection: Selection = null;
  let sequence = 0, worker: Worker | undefined, timer: number | undefined;
  let draft = false, url: string | undefined, catalog: Promise<readonly CatalogSelection[]> | undefined;
  let busy = false, writing = false;
  let route = options?.stored?.summary ?? null, savedRevision = 0, initialName = '', initialProject = '';
  let pendingRequest: { key: string; id: string } | null = null;

  dialog.className = 'structure-dialog';
  dialog.id = 'structure-import-dialog';
  dialog.setAttribute('aria-label', '合成路线');
  bar.className = 'structure-controls';
  meta.id = 'structure-file-summary';
  meta.className = 'structure-file-summary';
  status.id = 'structure-import-status';
  status.className = 'structure-status';
  status.setAttribute('role', 'status');
  intro.className = 'structure-hint';
  file.type = 'file'; file.accept = '.cdxml'; file.name = 'structure-file';
  file.setAttribute('aria-label', '选择 CDXML 文件');
  fileLabel.className = 'btn btn--primary structure-file-label';
  fileLabel.append(file);
  drop.className = 'structure-drop';
  drop.append(fileLabel, node('span', '或拖放一个 CDXML 文件'));
  workspace.className = 'structure-workspace';
  workspace.hidden = true;
  nav.className = 'structure-nav';
  nav.setAttribute('aria-label', '导入对象导航');
  preview.className = 'structure-preview';
  inspector.className = 'structure-inspector';
  inspector.setAttribute('aria-label', '对象详情和确认');
  structures.setAttribute('aria-label', '导入结构');
  steps.setAttribute('aria-label', '反应步骤候选');
  repeats.className = 'structure-hint';

  const closeButton = button('关闭合成路线', () => tryClose());
  const abortButton = button('取消解析', () => {
    sequence++; stop(); announce('已取消解析。');
  });
  const calculateButton = button('只读投料与产率', () => {
    if (!session || selection?.kind !== 'step') return;
    if (draft) { announce('请先保存或确认当前步骤角色。', true); return; }
    const current = session, stepId = selection.id;
    void import('./calculation-view').then(({ openCalculation }) => {
      if (dialog.open && session === current && selection?.id === stepId && !draft) openCalculation(current, stepId);
    }).catch(error => announce(message(error), true));
  });
  const manualButton = button('新建人工步骤', () => {
    if (!session || !mayDiscardInputs()) return;
    const id = session.addManualStep();
    changeSelection({ kind: 'step', id });
    announce('已新增人工步骤。请选择参与结构与角色。');
  });
  bar.append(calculateButton, abortButton, closeButton);
  abortButton.hidden = true;
  calculateButton.disabled = true;
  header.className = 'structure-header';
  header.append(title, bar);
  const pageLabel = node('label', '图页'), filterLabel = node('label', '识别状态');
  pageLabel.append(pages); filterLabel.append(filter);
  filter.append(new Option('全部状态', ''), ...statesList.map(([key, label]) => new Option(label, key)));
  nav.append(pageLabel, filterLabel, node('h3', '结构列表'), structures,
    node('h3', '反应步骤'), manualButton, steps, repeats);
  const topChrome = node('div'), dropRow = node('div');
  topChrome.className = 'structure-chrome';
  dropRow.className = 'structure-toolbar-row';
  dropRow.append(drop, routeForm);
  topChrome.append(intro, dropRow, meta, status);
  preview.append(node('h3', '原始绘图重建'), viewport.host);
  workspace.append(nav, preview, inspector);
  dialog.append(header, topChrome, workspace);
  document.body.append(dialog);
  dialog.showModal();

  const announce = (text: string, failure = false) => {
    status.textContent = text; status.dataset.error = String(failure);
  };
  const message = (error: unknown) => error instanceof Error ? error.message : '操作未完成，请重试。';
  const clearUrl = () => { if (url) URL.revokeObjectURL(url); url = undefined; };
  const routeBlock = () => editor?.blocked() ?? null;
  const writeBlock = () => routeBlock() ?? (route?.archived ? '路线已归档，从项目中恢复后可编辑。' :
    route && editor?.projects().find(project => project.id === route?.projectId)?.archived ? '项目已归档，恢复项目后可编辑路线。' : null);
  const unsavedRoute = () => Boolean(session && (session.revision !== savedRevision ||
    editor && (routeName.value !== initialName || routeProject.value !== initialProject)));
  const refreshRouteForm = () => {
    routeForm.hidden = !editor || !session;
    if (!editor || !session) return;
    routeState.textContent = writeBlock() ?? (route ? (unsavedRoute() || draft ? '有未保存修改' : '已保存到项目') : '可保存部分确认的路线');
    saveRouteButton.disabled = Boolean(writeBlock() || draft || busy || writing || route && !unsavedRoute());
    routeName.disabled = Boolean(writeBlock() || writing);
    routeProject.disabled = Boolean(writeBlock() || route || writing);
    const create = inspector.querySelector<HTMLButtonElement>('[data-route-create]');
    if (create) create.disabled = Boolean(writeBlock() || draft || busy || writing || create.dataset.routeCreate !== 'true');
  };
  const touched = () => { draft = true; calculateButton.disabled = true; refreshRouteForm(); };
  routeName.oninput = routeProject.onchange = refreshRouteForm;
  routeForm.onsubmit = event => { event.preventDefault(); void persistRoute(); };
  const mayDiscardInputs = () => !draft || window.confirm('当前输入尚未暂存，是否放弃这些输入？');
  const mayDiscardSession = () => !draft && !unsavedRoute() || window.confirm('关闭或更换文件会丢弃当前会话尚未保存的修正和确认。是否继续？');

  function stop() {
    clearTimeout(timer); worker?.terminate(); worker = undefined;
    abortButton.hidden = true; busy = false; workspace.inert = false;
    refreshRouteForm();
    calculateButton.disabled = !session || selection?.kind !== 'step' || draft || session.step(selection.id).relation !== 'confirmed';
  }
  function tryClose() { if (!writing && mayDiscardSession()) dialog.close(); }
  dialog.oncancel = event => { event.preventDefault(); tryClose(); };
  dialog.addEventListener('close', () => { sequence++; stop(); clearUrl(); viewport.dispose(); session = null; dialog.remove(); }, { once: true });
  const getCatalog = () => (catalog ??= loadCatalog().catch(error => { catalog = undefined; throw error; }));

  function showSession(current: StructureImportSession) {
    session = current;
    const result = current.document;
    savedRevision = current.revision; draft = false; pendingRequest = null;
    title.textContent = route ? '合成路线 · ' + route.name : '合成路线';
    routeName.value = initialName = route?.name ?? (current.file.name.replace(/\.cdxml$/iu, '').slice(0, 160) || '未命名路线');
    if (editor) {
      const projects = editor.projects().filter(project => !project.archived || project.id === route?.projectId);
      routeProject.replaceChildren(...projects.map(project => new Option(project.name, project.id)));
      routeProject.value = initialProject = route?.projectId ?? projects.find(project => project.id === options?.projectId)?.id
        ?? projects.find(project => project.id === 'default-project')?.id ?? projects[0]?.id ?? '';
    }
    workspace.hidden = false; filter.value = '';
    dialog.classList.add('is-loaded');
    pages.replaceChildren(new Option('整体预览（逐页）', allPages),
      ...result.drawing.map((page, index) => new Option('第 ' + (index + 1) + ' 页', page.id)));
    pages.value = allPages;
    const first = result.structures[0];
    selection = first ? { kind: 'structure', id: first.id } : current.allSteps()[0] ? { kind: 'step', id: current.allSteps()[0]!.id } : null;
    render();
  }

  async function writeAction(action: () => Promise<void>) {
    if (writing || busy) return;
    const reason = writeBlock();
    if (reason) { announce(reason, true); return; }
    writing = true; workspace.inert = drop.inert = closeButton.disabled = calculateButton.disabled = true;
    refreshRouteForm();
    try { await action(); }
    catch (error) { announce(message(error), true); }
    finally {
      writing = false; workspace.inert = drop.inert = closeButton.disabled = false;
      if (dialog.open) render();
    }
  }

  async function persistRoute() {
    if (!session || !editor || draft) return;
    if (!routeName.value.trim()) { announce('请填写路线名称。', true); return; }
    await writeAction(async () => {
      const current = session!;
      const name = routeName.value.trim(), projectId = routeProject.value;
      route = await editor.save(current.snapshot(), projectId, name, route);
      savedRevision = current.revision;
      routeName.value = initialName = route.name; initialProject = route.projectId;
      title.textContent = '合成路线 · ' + route.name;
      pendingRequest = null;
      announce('路线已保存到项目。');
    });
  }

  function createExperiment(stepId: string, ids: readonly string[]) {
    if (!session || !editor || draft) return;
    if (!ids.length) { announce('请至少选择一个投料对象。', true); return; }
    void writeAction(async () => {
      const current = session!;
      const step = current.step(stepId);
      if (step.relation !== 'confirmed') current.updateRoles(stepId, step.roles, true);
      stepMaterials(current, stepId);
      if (!route || unsavedRoute()) {
        const name = routeName.value.trim();
        if (!name) throw new Error('请填写路线名称。');
        const projectId = routeProject.value;
        route = await editor.save(current.snapshot(), projectId, name, route);
        savedRevision = current.revision;
        routeName.value = initialName = route.name; initialProject = route.projectId;
        title.textContent = '合成路线 · ' + route.name;
        pendingRequest = null;
      }
      const key = JSON.stringify([route.id, route.revision, stepId, ids]);
      if (pendingRequest?.key !== key) pendingRequest = { key, id: crypto.randomUUID() };
      await editor.create(route, stepId, ids, pendingRequest.id);
      dialog.close();
    });
  }

  function openLinked(record: ReactionRecord) {
    if (!editor || !mayDiscardSession()) return;
    dialog.close();
    editor.openExperiment(record);
  }

  file.onchange = () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (chosen) void importFile(chosen);
  };
  drop.ondragover = event => {
    if (!event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault(); drop.classList.add('is-dragging');
  };
  drop.ondragleave = () => { drop.classList.remove('is-dragging'); };
  drop.ondrop = event => {
    event.preventDefault(); drop.classList.remove('is-dragging');
    const files = event.dataTransfer?.files;
    if (!files || files.length !== 1) { announce('请一次拖入一个 CDXML 文件。', true); return; }
    void importFile(files[0]!);
  };

  async function importFile(chosen: File) {
    if (writing) return;
    if (!/\.cdxml$/iu.test(chosen.name)) { announce('请选择扩展名为 .cdxml 的 ChemDraw 文件。', true); return; }
    if (chosen.size > maxFileBytes) { announce('CDXML 文件超过 2 MiB。', true); return; }
    if (!mayDiscardSession()) return;
    stop();
    const attempt = ++sequence, start = performance.now(), name = chosen.name.split(/[\\/]/u).at(-1)!.slice(0, 255);
    let workerReadyMs: number | null = null;
    busy = true; workspace.inert = true; abortButton.hidden = false; calculateButton.disabled = true;
    refreshRouteForm();
    announce('正在本机读取 ' + name + '…');
    const fail = (reason: string) => {
      if (attempt !== sequence) return;
      stop(); announce(reason + (session ? ' 已保留上一份会话。' : ''), true);
    };
    try {
      const bytes = await chosen.arrayBuffer();
      if (!dialog.open || attempt !== sequence) return;
      const launch = performance.now(), parser = new Worker(new URL('../../structure-import/worker.ts', import.meta.url), { type: 'module' });
      worker = parser;
      timer = window.setTimeout(() => fail('解析超时，已停止本次导入。'), 12_000);
      parser.onerror = event => { event.preventDefault(); fail('结构解析组件加载或运行失败，可重新导入。'); };
      parser.onmessageerror = () => fail('导入结果传输失败，请重试。');
      parser.onmessage = (event: MessageEvent<ImportResponse>) => {
        if (attempt !== sequence || worker !== parser) return;
        const response = event.data;
        if (response.type === 'ready') { workerReadyMs = performance.now() - launch; return; }
        if (response.type === 'failure') { fail(response.error); return; }
        stop();
        const result = response.result;
        route = null;
        showSession(new StructureImportSession({ name, bytes: chosen.size }, result));
        announce('导入完成。请核对图示、警告和所需的计算依据。');
        status.dispatchEvent(new CustomEvent('structure-import-complete', { detail: {
          workerReadyMs, totalMs: performance.now() - start, parserMs: result.elapsedMs, structures: result.structures.length, steps: result.steps.length,
        } }));
      };
      parser.postMessage(bytes, [bytes]);
    } catch (error) { fail(message(error)); }
  }

  function changeSelection(next: Selection, resetFilter = true) {
    selection = next; draft = false;
    if (resetFilter) filter.value = '';
    render();
  }
  function select(next: Selection, resetFilter = true) {
    if (!session || busy || !mayDiscardInputs()) return;
    if (next?.kind === 'structure') {
      const current = session.candidate(next.id).evidence;
      if (pages.value && pages.value !== current.page) pages.value = current.page;
    }
    if (next?.kind === 'step') {
      const targetPage = session.step(next.id).evidence?.page;
      if (pages.value && targetPage && pages.value !== targetPage) pages.value = targetPage;
    }
    changeSelection(next, resetFilter);
  }
  pages.onchange = () => {
    if (!session) return;
    if (!mayDiscardInputs()) {
      pages.value = pages.dataset.previous ?? '';
      return;
    }
    const next = session.document.structures.find(item => !pages.value || item.page === pages.value);
    changeSelection(next ? { kind: 'structure', id: next.id } : null);
  };
  filter.onchange = () => renderNavigation();
  const commit = (action: () => void, feedback: CommitFeedback) => {
    if (route && writeBlock()) { announce(writeBlock()!, true); return; }
    try {
      action(); draft = false; render();
      const resolved = typeof feedback === 'function' ? feedback() : feedback;
      if (typeof resolved === 'string') announce(resolved);
      else announce(resolved.text, Boolean(resolved.failure));
    }
    catch (error) { announce(message(error), true); }
  };

  function stepSummary(current: StructureImportSession, step: StepDecision) {
    const names = (ids: readonly string[]) => ids.map(id => {
      const val = current.values(id);
      return val.name !== '对象 ' + id ? val.name : val.formula ?? val.name;
    });
    const reactants = Object.entries(step.roles).filter(([, role]) => quantitativeRole(role)).map(([id]) => id);
    const targets = Object.entries(step.roles).filter(([, role]) => role === 'target').map(([id]) => id);
    const left = names(reactants.length ? reactants : step.evidence?.reactants ?? []).slice(0, 2).join(' + ');
    const right = names(targets.length ? targets : step.evidence?.products ?? []).slice(0, 2).join(' + ');
    return left || right ? (left || '未指定') + ' → ' + (right || '未指定') : '';
  }

  function renderNavigation() {
    if (!session) return;
    structures.replaceChildren();
    const current = session;
    const shown = current.document.structures.filter(item => (!pages.value || item.page === pages.value)
      && (!filter.value || reviewState(item) === filter.value));
    for (const item of shown) {
      const row = node('li'), values = current.values(item.id), review = current.candidate(item.id).decision;
      const itemButton = button('对象 ' + item.id + ' · ' + [values.name === '对象 ' + item.id ? null : values.name, values.formula].filter(Boolean).join(' · '),
        () => select({ kind: 'structure', id: item.id }, false));
      itemButton.setAttribute('aria-pressed', String(selection?.kind === 'structure' && selection.id === item.id));
      const blocked = Boolean(values.conflict || values.average === null || (!values.formula && !review.correction?.massOnly));
      const ready = !review.excluded && !blocked && review.review.composition !== 'pending'
        && review.review.mass === 'confirmed' && review.review.form === 'confirmed';
      const stateLabel = review.excluded ? '已排除'
        : blocked ? (values.conflict ? '存在冲突 · 需核对' : reviewLabels[reviewState(item)] + ' · 需补全')
        : ready ? '已就绪'
        : reviewLabels[reviewState(item)] + ' · 待核对';
      if (!review.excluded) itemButton.dataset.state = blocked ? 'error' : ready ? 'ready' : 'warn';
      const state = node('small', stateLabel);
      itemButton.append(state); row.append(itemButton); structures.append(row);
    }
    if (!shown.length) structures.append(node('li', '本页或当前筛选无结构'));
    steps.replaceChildren();
    for (const step of current.allSteps()) {
      if (pages.value && step.evidence && step.evidence.page !== pages.value) continue;
      const summary = stepSummary(current, step);
      const row = node('li'), choose = button('步骤 ' + step.id + (summary ? ' · ' + summary : ''),
        () => select({ kind: 'step', id: step.id }, false));
      const broken = step.origin === 'references' && step.evidence?.relationStatus === 'review-required';
      const statusText = step.relation === 'confirmed' ? '已就绪'
        : broken ? '存在异常 · 需新建人工步骤'
        : step.origin === 'layout' ? '布局推断 · 待确认' : '待确认';
      choose.dataset.state = step.relation === 'confirmed' ? 'ready' : broken ? 'error' : 'warn';
      const statusNode = node('small', statusText);
      choose.setAttribute('aria-pressed', String(selection?.kind === 'step' && selection.id === step.id));
      choose.append(statusNode); row.append(choose); steps.append(row);
    }
    repeats.textContent = current.document.repeatedDrawings.length ? '疑似重复绘图 · '
      + current.document.repeatedDrawings.map(ids => ids.join(' / ')).join('，') + '。保留为独立对象。' : '';
  }

  function render() {
    if (!session) return;
    const current = session, result = current.document, counts = new Map<string, number>();
    for (const item of result.structures) { const state = reviewState(item); counts.set(state, (counts.get(state) ?? 0) + 1); }
    meta.textContent = current.file.name + ' · ' + current.file.bytes.toLocaleString('zh-CN') + ' 字节 · ' + result.pages + ' 页 · '
      + result.structures.length + ' 个结构 · ' + result.steps.length + ' 个文件候选步骤 · '
      + statesList.map(([id, title]) => title + ' ' + (counts.get(id) ?? 0)).join(' / ')
      + (result.ignoredArrows.length ? ' · ' + result.ignoredArrows.length + ' 个箭头待核对' : '');
    pages.dataset.previous = pages.value;
    renderNavigation();
    clearUrl();
    let pageId = pages.value, emphasis: string[] = [];
    inspector.replaceChildren();
    if (selection?.kind === 'structure') {
      pageId ||= current.candidate(selection.id).evidence.page;
      emphasis = [selection.id];
      inspector.append(renderMaterial(current, selection.id, { commit, unsaved: touched, catalog: getCatalog, revokeOnExit: value => { url = value; } }));
    } else if (selection?.kind === 'step') {
      const step = current.step(selection.id);
      pageId ||= step.evidence?.page ?? '';
      emphasis = [...Object.keys(step.roles).filter(id => step.roles[id] !== 'excluded'), ...step.evidence?.arrowIds ?? []];
      inspector.append(renderStep(current, step, { commit }));
      if (editor) inspector.append(routeStepActions(current, step, route, editor, writeBlock(), commit,
        ids => createExperiment(step.id, ids), openLinked));
    } else inspector.append(node('p', '从左侧选择结构或步骤查看证据。'));
    const drawing = result.drawing.find(page => page.id === pageId) ?? result.drawing[0];
    preview.querySelector('h3')!.textContent = '原始绘图重建' + (drawing ? ' · 第 ' + (result.drawing.indexOf(drawing) + 1) + ' 页' : '');
    viewport.set(drawing, emphasis);
    if (route && writeBlock()) {
      for (const control of inspector.querySelectorAll<HTMLInputElement>('form input, form select, form button, form textarea')) control.disabled = true;
    }
    refreshRouteForm();
    manualButton.disabled = Boolean(route && writeBlock());
    calculateButton.disabled = selection?.kind !== 'step' || current.step(selection.id).relation !== 'confirmed' || busy || writing || draft;
  }

  if (options?.stored) {
    showSession(StructureImportSession.resume(options.stored.snapshot));
    announce('已打开保存的路线，恢复原图证据和确认数据。');
  }
}
