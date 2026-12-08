import type { Experiment } from '../history/experiment';
import type { WorkspaceSnapshot } from '../history/workspace';
import { findRow, setMessage, state, updateRow } from './model';
import { button, formDialog, node, value } from './project-dialog';
import { displayNumber, pick, type CompoundLoader } from './tool-dialog';

interface ToolActions {
  load: CompoundLoader;
  workspace: () => WorkspaceSnapshot | null;
  blocked: () => boolean;
  apply: (details: Experiment, create: boolean) => Promise<boolean>;
  notes: (text: string) => Promise<void>;
  recipe: (exit: () => void) => Promise<void>;
}

export function openChemTools(actions: ToolActions) {
  const menu = node('dialog'), head = node('header'), headLeft = node('div'), heading = node('h2', '计算工具');
  const headMeta = node('span', '离线化学计量与配制工具箱'), body = node('div'), bar = node('div');
  const foot = node('footer'), status = node('p'), footActions = node('div');
  menu.className = 'ls-dialog ls-dialog--hub project-editor chem-tool';
  menu.setAttribute('aria-label', '计算工具');
  head.className = 'ls-dialog-head';
  headLeft.className = 'ls-dialog-head-left';
  heading.className = 'ls-dialog-title';
  headMeta.className = 'ls-dialog-head-meta';
  headLeft.append(heading, headMeta);
  head.append(headLeft);

  body.className = 'ls-dialog-body ls-hub-body';
  bar.className = 'ls-hub-grid project-toolbar';

  foot.className = 'ls-dialog-foot';
  status.className = 'ls-dialog-status';
  status.setAttribute('role', 'status');
  footActions.className = 'ls-dialog-foot-actions';

  const reopen = () => { if (!menu.open && menu.isConnected) menu.showModal(); };
  const launch = (label: string, desc: string, open: () => Promise<void>) => {
    const card = node('button');
    card.type = 'button';
    card.className = 'ls-hub-card';
    card.setAttribute('aria-label', label);
    const titleEl = node('span', label);
    titleEl.className = 'ls-hub-card-title';
    const descEl = node('span', desc);
    descEl.className = 'ls-hub-card-desc';
    card.append(titleEl, descEl);
    card.onclick = () => {
      menu.close();
      void open().catch(e => { status.textContent = e instanceof Error ? e.message : String(e); reopen(); });
    };
    return card;
  };
  const yieldTool = async (mw?: number, formula?: string, exit = reopen) => {
    const { openYieldTool } = await import('./yield-tool');
    openYieldTool(actions.load, actions.apply, exit, mw, formula);
  };
  async function average(mw: number, formula: string) {
    const snapshot = actions.workspace();
    const active = snapshot?.records.find(row => row.id === snapshot.head.activeId);
    const choices: [string, string][] = [['yield', '独立产率计算器的产物平均摩尔质量']];
    if (!actions.blocked() && active) {
      choices.push(['product', '实验详情的产物平均摩尔质量'], ...state.rows.map((row, i): [string, string] =>
        ['row:' + row.id, `第 ${i + 1} 行 ${row.name || '未命名试剂'}（原值 ${displayNumber(row.mw, 'g/mol')}）`]));
    }
    const form = await formDialog('应用平均摩尔质量', [pick('target', '应用目标', choices)], '查看应用内容',
      `${formula} · CIAAW 2024 · ${mw} g/mol`);
    if (!form) return;
    const target = value(form, 'target');
    if (target === 'yield') { await yieldTool(mw, formula, () => {}); return; }
    if (target === 'product') { await actions.apply({ productMw: String(mw), formula }, false); return; }
    const row = findRow(target.slice(4));
    if (!row || !active || actions.blocked()) throw new Error('当前投料行不可写入');
    const old = row.mw;
    if (!await formDialog('确认填入投料行', [], '确认填充',
      `${active.draft.reactionName} · ${row.name || row.id} · 原值 ${displayNumber(old, 'g/mol')} → ${mw} g/mol · ${formula}（CIAAW 2024）`)) return;
    if (actions.workspace()?.head.activeId !== active.id || findRow(row.id)?.mw !== old || actions.blocked()) throw new Error('目标试剂已发生变更，请重新确认');
    updateRow(row.id, { mw, formulaSnapshot: { formula, source: 'CIAAW 2024' }, rawInputs: { ...row.rawInputs, mw: String(mw) } });
  }
  bar.append(
    launch('分子式与质谱', 'CIAAW 2024 平均/精确质量、理论 m/z、ppm 偏差与质量差', async () => {
      const { openMassSpectrum } = await import('./mass-spectrum-tool');
      openMassSpectrum({ load: actions.load, rows: () => state.rows.map((r, i) => ({
        label: `第 ${i + 1} 行 ${r.name || '未命名试剂'}`, compoundId: r.compoundReference?.id, ...(r.formulaSnapshot ? { formula: r.formulaSnapshot.formula } : {}),
      })), applyAverage: (mw, formula) => void average(mw, formula).catch(e => setMessage(String(e))), applyNotes: actions.notes }, reopen);
    }),
    launch('溶液配制与稀释', '称量/定容/浓度换算、C₁V₁=C₂V₂、连续梯度稀释与混合溶剂', async () => {
      (await import('./solution-tool')).openSolutionTool(actions.load, reopen);
    }),
    launch('产率计算', '多原料限制性底物判定、理论产物与分离产率并支持关联反应', yieldTool),
    launch('实验配方', '常用缓冲液/体系配方库，按目标规模比例缩放并导出或关联反应', () => actions.recipe(reopen)),
  );
  body.append(bar);
  footActions.append(button('关闭', () => { menu.remove(); }));
  foot.append(status, footActions);
  menu.append(head, body, foot);
  menu.addEventListener('cancel', event => { event.preventDefault(); menu.remove(); });
  document.body.append(menu); reopen();
}
