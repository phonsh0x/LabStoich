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
  const menu = node('dialog'), bar = node('div'), status = node('p');
  menu.className = 'project-editor chem-tool';
  menu.setAttribute('aria-label', '计算工具'); status.setAttribute('role', 'status');
  bar.className = 'project-toolbar';
  const reopen = () => { if (!menu.open && menu.isConnected) menu.showModal(); };
  const launch = (label: string, open: () => Promise<void>) => button(label, () => {
    menu.close();
    void open().catch(e => { status.textContent = e instanceof Error ? e.message : String(e); reopen(); });
  });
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
  bar.append(launch('分子式与质谱', async () => {
    const { openMassSpectrum } = await import('./mass-spectrum-tool');
    openMassSpectrum({ load: actions.load, rows: () => state.rows.map((r, i) => ({
      label: `第 ${i + 1} 行 ${r.name || '未命名试剂'}`, compoundId: r.compoundReference?.id, ...(r.formulaSnapshot ? { formula: r.formulaSnapshot.formula } : {}),
    })), applyAverage: (mw, formula) => void average(mw, formula).catch(e => setMessage(String(e))), applyNotes: actions.notes }, reopen);
  }), launch('溶液配制与稀释', async () => {
    (await import('./solution-tool')).openSolutionTool(actions.load, reopen);
  }), launch('产率计算', yieldTool), launch('实验配方', () => actions.recipe(reopen)));
  menu.append(node('h2', '计算工具'), bar, status, button('关闭', () => { menu.remove(); }));
  menu.addEventListener('cancel', event => { event.preventDefault(); menu.remove(); });
  document.body.append(menu); reopen();
}
