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
  const dialog = node('dialog'), head = node('header'), headLeft = node('div'), heading = node('h2', title);
  const form = node('form'), foot = node('footer'), controls = node('div'), warning = node('p');
  const formId = 'ls-form-' + crypto.randomUUID();
  const isConfirmOnly = fields.length === 0 && !decorate;
  dialog.className = `ls-dialog ${isConfirmOnly ? 'ls-dialog--confirm' : 'ls-dialog--form'} project-editor`;
  dialog.setAttribute('aria-label', title);
  head.className = 'ls-dialog-head';
  headLeft.className = 'ls-dialog-head-left';
  heading.className = 'ls-dialog-title';
  headLeft.append(heading);
  head.append(headLeft);

  form.id = formId;
  form.className = 'ls-dialog-body ls-form-body';
  if (instruction) {
    const note = node('p', instruction);
    note.className = 'ls-form-instruction';
    form.append(note);
  }
  appendFields(form, fields, readOnly);
  decorate?.(form);

  foot.className = 'ls-dialog-foot';
  warning.className = 'ls-dialog-status ls-dialog-alert';
  warning.setAttribute('role', 'alert');
  controls.className = 'ls-dialog-foot-actions project-toolbar';
  const cancelBtn = button(readOnly ? '关闭' : '取消', () => dialog.close());
  controls.append(cancelBtn);
  if (!readOnly) {
    const save = node('button', submit);
    save.type = 'submit';
    save.setAttribute('form', formId);
    save.className = 'btn btn--primary btn--small';
    controls.append(save);
  }
  foot.append(warning, controls);
  dialog.append(head, form, foot);
  document.body.append(dialog);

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
