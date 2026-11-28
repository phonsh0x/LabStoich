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
  const dialog = node('dialog'), form = node('form'), titleNode = node('h2', title);
  const inputs = node('div'), controls = node('div'), output = node('output'), actions = node('div'), help = node('p'), error = node('p');
  const submit = node('button', '计算'), copy = button('复制结果', async () => {
    try { await navigator.clipboard.writeText(output.textContent ?? ''); error.textContent = '已复制结果'; }
    catch { error.textContent = '复制失败，可选中结果手动复制'; }
  });
  dialog.className = 'project-editor chem-tool';
  dialog.setAttribute('aria-label', title);
  inputs.className = 'chem-tool-fields'; controls.className = actions.className = 'project-toolbar';
  output.className = 'chem-tool-result'; error.setAttribute('role', 'status');
  submit.type = 'submit'; submit.className = 'btn btn--primary'; copy.disabled = true;
  const buttons = node('div'); buttons.className = 'project-toolbar';
  controls.append(submit, copy, button('关闭', () => dialog.close()));
  form.append(titleNode, help, buttons, inputs, controls, error, output, actions);
  dialog.append(form); document.body.append(dialog);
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
