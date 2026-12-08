import { appendFields, button, node, type Field } from './project-dialog';
import { parseNumber } from './format';
import type { Compound } from '../chemistry/types';

export function optionalNumber(form: FormData, key: string, label = key): number | undefined {
  const raw = String(form.get(key) ?? '').trim();
  if (raw === '') return undefined;
  const n = parseNumber(raw);
  if (n === null) throw new Error(`${label}需为有限数值`);
  return n;
}

export function requiredNumber(form: FormData, key: string, label: string): number {
  const n = optionalNumber(form, key, label);
  if (n === undefined) throw new Error(`请填写${label}`);
  return n;
}

export const numeric = (key: string, label: string, value: string | number = '', group?: string): Field =>
  ({ key, label, kind: 'text', value: String(value), ...(group ? { group } : {}) });
export const pick = (key: string, label: string, choices: NonNullable<Field['choices']>, value?: string): Field =>
  ({ key, label, choices, value: value ?? choices[0]?.[0] ?? '' });
export const displayNumber = (value: number | null | undefined, unit = '') =>
  value === null || value === undefined ? '待填写或不可用' : [Number(value.toPrecision(9)), unit].filter(Boolean).join(' ');

export interface ToolResult { text: string; actions?: HTMLElement[] }
export function toolDialog(title: string, onClose?: () => void) {
  const dialog = node('dialog'), head = node('header'), headLeft = node('div'), titleNode = node('h2', title);
  const buttons = node('div'), form = node('form'), inputs = node('div'), foot = node('footer');
  const controls = node('div'), output = node('output'), actions = node('div'), help = node('p'), error = node('p');
  const formId = 'ls-tool-' + crypto.randomUUID();
  const submit = node('button', '计算'), copy = button('复制结果', async () => {
    try { await navigator.clipboard.writeText(output.textContent ?? ''); error.textContent = '已复制结果'; }
    catch { error.textContent = '复制失败，可选中结果手动复制'; }
  });
  dialog.className = 'ls-dialog ls-dialog--tool project-editor chem-tool';
  dialog.setAttribute('aria-label', title);

  head.className = 'ls-dialog-head';
  headLeft.className = 'ls-dialog-head-left';
  titleNode.className = 'ls-dialog-title';
  headLeft.append(titleNode);
  head.append(headLeft);

  buttons.className = 'ls-tool-bar project-toolbar';

  form.id = formId;
  form.className = 'ls-dialog-body ls-tool-body';
  help.className = 'ls-tool-help';
  inputs.className = 'chem-tool-fields';
  error.className = 'ls-tool-error';
  error.setAttribute('role', 'status');
  output.className = 'chem-tool-result';
  actions.className = 'ls-tool-result-actions project-toolbar';
  form.append(help, inputs, error, output, actions);

  foot.className = 'ls-dialog-foot ls-dialog-foot--end';
  controls.className = 'ls-dialog-foot-actions project-toolbar';
  submit.type = 'submit';
  submit.setAttribute('form', formId);
  submit.className = 'btn btn--primary btn--small';
  copy.disabled = true;
  controls.append(button('关闭', () => dialog.close()), copy, submit);
  foot.append(controls);

  dialog.append(head, buttons, form, foot);
  document.body.append(dialog);
  dialog.addEventListener('close', () => { dialog.remove(); onClose?.(); }, { once: true });
  const clear = () => { error.textContent = output.textContent = ''; copy.disabled = true; actions.replaceChildren(); };
  form.oninput = clear;
  const render = (fields: Field[], calculate: (data: FormData) => ToolResult, hint: string) => {
    clear(); inputs.replaceChildren(); appendFields(inputs, fields); help.textContent = hint;
    form.onsubmit = event => {
      event.preventDefault();
      clear();
      try {
        const result = calculate(new FormData(form));
        output.textContent = result.text; copy.disabled = false;
        if (result.actions) actions.append(...result.actions);
        output.scrollIntoView({ block: 'nearest' });
      } catch (e) { error.textContent = e instanceof Error ? e.message : String(e); }
    };
  };
  return { dialog, form, inputs, buttons, render, help, output, controls, error, clear,
    open: () => dialog.showModal(), close: () => dialog.close() };
}

export type CompoundLoader = () => Promise<readonly Compound[]>;
export async function searchableCompounds(host: HTMLElement, load: CompoundLoader, onSelect: (compound: Compound) => void) {
  const compounds = await load();
  if (!host.isConnected) return;
  const input = node('input'), list = node('datalist'), label = node('label', '化合物库（名称、CAS 或 ID）');
  list.id = 'catalog-picker-' + crypto.randomUUID();
  input.setAttribute('list', list.id);
  const byLabel = new Map<string, Compound>();
  for (const compound of compounds) {
    const label = [compound.preferredName, compound.cas, compound.compoundId].filter(Boolean).join(' · ');
    byLabel.set(label, compound);
    list.append(new Option(label));
  }
  label.append(input); host.prepend(label, list);
  input.onchange = () => {
    const selected = byLabel.get(input.value) ?? compounds.find(c => c.compoundId === input.value || c.cas === input.value);
    if (!selected) { input.setCustomValidity('请从列表选择明确的化合物身份'); input.reportValidity(); return; }
    onSelect(selected);
  };
  input.oninput = () => input.setCustomValidity('');
}

export function setControl(form: HTMLFormElement, key: string, value: string | number | null | undefined) {
  const control = form.elements.namedItem(key);
  if (control instanceof HTMLInputElement || control instanceof HTMLSelectElement || control instanceof HTMLTextAreaElement) {
    control.value = value == null ? '' : String(value);
  }
}
