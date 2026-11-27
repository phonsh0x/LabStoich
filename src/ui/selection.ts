/**
 * 表格行选中状态：仅用于界面联动（详情面板、异常定位）。
 * 不进入持久化草稿，也不影响计算结果。
 */

import { state } from './model';

type Listener = (rowId: string | null) => void;

const listeners = new Set<Listener>();
let current: string | null = null;

function exists(rowId: string | null): string | null {
  if (!rowId) return null;
  return state.rows.some((row) => row.id === rowId) ? rowId : null;
}

/** 当前选中行；若尚未选中或该行已删除，回落到基准行。 */
export function selectedRowId(): string | null {
  const valid = exists(current);
  if (valid) return valid;
  return exists(state.baseReagentId) ?? (state.rows[0]?.id ?? null);
}

export function selectRow(rowId: string | null): void {
  const next = exists(rowId);
  if (next === exists(current)) return;
  current = next;
  for (const listener of listeners) listener(selectedRowId());
}

export function subscribeSelection(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
