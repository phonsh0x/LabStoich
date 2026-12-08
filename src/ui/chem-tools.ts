import type { Experiment } from '../history/experiment';
import type { WorkspaceSnapshot } from '../history/workspace';
import { findRow, setMessage, state, updateRow } from './model';
import { selectedRowId } from './selection';
import type { CompoundLoader } from './tool-dialog';

export type ChemToolId = 'mass-spectrum' | 'solution' | 'yield' | 'recipe';

export interface ToolActions {
  load: CompoundLoader;
  workspace: () => WorkspaceSnapshot | null;
  blocked: () => boolean;
  apply: (details: Experiment, create: boolean) => Promise<boolean>;
  notes: (text: string) => Promise<void>;
  recipe: (exit: () => void) => Promise<void>;
}

const noop = () => {};

export async function openChemTool(tool: ChemToolId, actions: ToolActions): Promise<void> {
  const openYield = async (mw?: number, formula?: string) => {
    const { openYieldTool } = await import('./yield-tool');
    openYieldTool(actions.load, actions.apply, noop, mw, formula);
  };

  if (tool === 'solution') {
    (await import('./solution-tool')).openSolutionTool(actions.load, noop);
    return;
  }
  if (tool === 'yield') {
    await openYield();
    return;
  }
  if (tool === 'recipe') {
    await actions.recipe(noop);
    return;
  }

  const averageTargets = (): { choices: [string, string][]; defaultTarget: string } => {
    const snapshot = actions.workspace();
    const active = snapshot?.records.find(row => row.id === snapshot.head.activeId);
    const choices: [string, string][] = [];
    if (!actions.blocked() && active) {
      for (const [i, row] of state.rows.entries()) {
        choices.push(['row:' + row.id, `第 ${i + 1} 行 ${row.name || '未命名试剂'}`]);
      }
      choices.push(['product', '当前实验产物 MW']);
    }
    choices.push(['yield', '独立产率计算器']);
    const preferredRow = findRow(selectedRowId() ?? '') ?? findRow(state.baseReagentId ?? '') ?? state.rows[0];
    const defaultTarget = !actions.blocked() && active && preferredRow ? 'row:' + preferredRow.id : 'yield';
    return { choices, defaultTarget };
  };

  async function applyAverage(mw: number, formula: string, target: string): Promise<string> {
    if (target === 'yield') {
      await openYield(mw, formula);
      return `已打开产率计算器并预填 ${mw} g/mol（${formula}）`;
    }
    const snapshot = actions.workspace();
    const active = snapshot?.records.find(row => row.id === snapshot.head.activeId);
    if (!active || actions.blocked()) throw new Error('当前页面不可写入投料行');
    if (target === 'product') {
      await actions.apply({ productMw: String(mw), formula }, false);
      const text = `已将 ${mw} g/mol（${formula}）填入当前实验产物摩尔质量。`;
      setMessage(text);
      return text;
    }
    const rowId = target.startsWith('row:') ? target.slice(4) : target;
    const row = findRow(rowId);
    if (!row) throw new Error('目标投料行不存在');
    updateRow(row.id, {
      mw,
      formulaSnapshot: { formula, source: 'CIAAW 2024' },
      rawInputs: { ...row.rawInputs, mw: String(mw) },
    });
    const rowLabel = row.name.trim() || `第 ${state.rows.indexOf(row) + 1} 行`;
    const text = `已将 ${mw} g/mol（${formula}）填入「${rowLabel}」。`;
    setMessage(text);
    return text;
  }

  const { openMassSpectrum } = await import('./mass-spectrum-tool');
  openMassSpectrum({
    load: actions.load,
    rows: () => state.rows.map((r, i) => ({
      label: `第 ${i + 1} 行 ${r.name || '未命名试剂'}`,
      compoundId: r.compoundReference?.id,
      ...(r.formulaSnapshot ? { formula: r.formulaSnapshot.formula } : {}),
    })),
    averageTargets,
    applyAverage,
    applyNotes: actions.notes,
  }, noop);
}
