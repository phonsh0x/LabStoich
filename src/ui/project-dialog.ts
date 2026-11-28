export type Field = { key: string; label: string; value?: string; kind?: 'text' | 'textarea' | 'color' | 'date' | 'number';
  choices?: [string, string][]; group?: string; list?: string };

export const node = <K extends keyof HTMLElementTagNameMap>(tag: K, label?: string) => {
  const element = document.createElement(tag);
  if (label) element.textContent = label;
  return element;
};
export const value = (form: FormData, key: string) => String(form.get(key) ?? '');
export function button(label: string, action: () => void) {
  const element = node('button', label);
  element.type = 'button';
  element.className = 'btn btn--small';
  element.onclick = action;
  return element;
}

export function appendFields(host: HTMLElement, fields: Field[], readOnly = false): void {
  const groups = new Map<string, HTMLFieldSetElement>();
  for (const field of fields) {
    const label = node('label', field.label);
    const control = field.choices ? node('select') : field.kind === 'textarea' ? node('textarea') : node('input');
    if (control instanceof HTMLInputElement) {
      control.type = field.kind ?? 'text';
      if (field.kind === 'number') control.step = 'any';
    }
    if (control instanceof HTMLSelectElement) for (const [key, text] of field.choices!) control.add(new Option(text, key));
    control.name = field.key;
    control.value = field.value ?? '';
    control.disabled = readOnly;
    if (control instanceof HTMLInputElement && field.list) control.setAttribute('list', field.list);
    label.append(control);
    if (!field.group) { host.append(label); continue; }
    let group = groups.get(field.group);
    if (!group) {
      group = node('fieldset');
      group.append(node('legend', field.group));
      groups.set(field.group, group);
      host.append(group);
    }
    group.append(label);
  }
}

export async function formDialog(title: string, fields: Field[], submit = '确定', instruction = '', readOnly = false,
  validate?: (data: FormData) => unknown, decorate?: (form: HTMLFormElement) => void): Promise<FormData | null> {
  const dialog = node('dialog'), form = node('form'), heading = node('h2', title);
  dialog.className = 'project-editor';
  dialog.setAttribute('aria-label', title);
  form.append(heading);
  if (instruction) form.append(node('p', instruction));
  appendFields(form, fields, readOnly);
  decorate?.(form);
  const controls = node('div'), save = node('button', submit);
  controls.className = 'project-toolbar';
  save.type = 'submit'; save.className = 'btn btn--primary';
  if (!readOnly) controls.append(save);
  controls.append(button(readOnly ? '关闭' : '取消', () => dialog.close()));
  const warning = node('p');
  warning.setAttribute('role', 'alert');
  form.append(warning, controls); dialog.append(form); document.body.append(dialog);
  let result: FormData | null = null;
  form.onsubmit = event => {
    event.preventDefault();
    if (readOnly) { dialog.close(); return; }
    const data = new FormData(form);
    try { validate?.(data); }
    catch (error) { warning.textContent = error instanceof Error ? error.message : String(error); return; }
    result = data;
    dialog.close();
  };
  return new Promise(resolve => {
    dialog.addEventListener('close', () => { dialog.remove(); resolve(result); }, { once: true });
    dialog.showModal();
  });
}
