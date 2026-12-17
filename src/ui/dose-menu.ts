import type { DoseMode, ReagentRow } from './model';

export type DoseChoice = DoseMode | 'solution';

export interface DoseControls {
  readonly chooseDose: (rowId: string, choice: DoseChoice) => void;
  readonly editorBlocked: () => boolean;
}

let active: { trigger: HTMLButtonElement; close: () => void } | undefined;

export function closeDoseMenu(): void {
  active?.close();
}

export function doseTrigger(row: ReagentRow, index: number): string {
  const label = row.solution ? '溶液' : row.mode === 'mass' ? '称重' : '液体';
  const title = `第 ${index + 1} 行投料方式：${label}（${row.mode === 'mass' ? '质量' : '体积'}）`;
  return `<button type="button" class="mode-toggle mode-toggle--${row.mode}" data-action="dose-mode"
    data-row="${row.id}" data-focus="mode:${row.id}" aria-label="${title}" title="${title}"
    aria-haspopup="menu" aria-expanded="false">${label}<svg class="icon" aria-hidden="true"><use href="#i-chevron-down"></use></svg></button>`;
}

export function toggleDoseMenu(trigger: HTMLButtonElement, row: ReagentRow, controls: DoseControls): void {
  const same = active?.trigger === trigger;
  closeDoseMenu();
  if (same) return;

  const menu = document.createElement('div');
  menu.id = 'dose-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', '选择投料方式');
  const controller = new AbortController();
  const { signal } = controller;
  function close(): void {
    controller.abort();
    menu.remove();
    trigger.setAttribute('aria-expanded', 'false');
    trigger.removeAttribute('aria-controls');
    active = undefined;
  }
  active = { trigger, close };

  // 溶液仍可按总质量或总体积录入。只有在原弹窗中明确移除规格才回到纯试剂计算。
  const choices: [DoseChoice, string][] = [
    ['mass', row.solution ? '溶液称重（质量）' : '固体称重（质量）'],
    ['volume', row.solution ? '溶液量取（体积）' : '液体量取（体积）'],
    ['solution', '商品溶液'],
  ];
  const items = choices.map(([choice, label]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.dataset['doseChoice'] = choice;
    button.textContent = label;
    if (choice === 'solution') {
      button.setAttribute('role', 'menuitem');
      button.setAttribute('aria-haspopup', 'dialog');
      button.disabled = controls.editorBlocked();
      if (row.solution) button.title = '编辑或移除商品溶液规格';
    } else {
      button.setAttribute('role', 'menuitemradio');
      button.setAttribute('aria-checked', String(row.mode === choice));
    }
    button.onclick = () => {
      close();
      trigger.focus({ preventScroll: true });
      controls.chooseDose(row.id, choice);
    };
    menu.append(button);
    return button;
  }).filter(button => !button.disabled);

  document.body.append(menu);
  trigger.setAttribute('aria-expanded', 'true');
  trigger.setAttribute('aria-controls', menu.id);
  const rect = trigger.getBoundingClientRect();
  const { offsetWidth: width, offsetHeight: height } = menu;
  const top = rect.bottom + height + 12 <= innerHeight ? rect.bottom + 4 : rect.top - height - 4;
  menu.style.left = Math.max(8, Math.min(rect.right - width, innerWidth - width - 8)) + 'px';
  menu.style.top = Math.max(8, top) + 'px';
  items.find(button => button.dataset['doseChoice'] === row.mode)?.focus({ preventScroll: true });

  menu.onkeydown = event => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      event.stopPropagation();
      if (event.key === 'Escape') event.preventDefault();
      close();
      trigger.focus({ preventScroll: true });
      return;
    }
    const index = items.findIndex(item => item === document.activeElement);
    const destinations: Record<string, number> = {
      ArrowDown: (index + 1) % items.length,
      ArrowUp: (index - 1 + items.length) % items.length,
      Home: 0,
      End: items.length - 1,
    };
    const next = destinations[event.key];
    if (next === undefined) return;
    event.preventDefault();
    items[next]?.focus();
  };
  function outside(event: Event): void {
    if (event.target instanceof Node && !menu.contains(event.target) && !trigger.contains(event.target)) close();
  }
  document.addEventListener('pointerdown', outside, { capture: true, signal });
  document.addEventListener('focusin', outside, { signal });
  document.addEventListener('scroll', () => {
    // 浏览器可能在弹出菜单后才通知此前的滚动。锚点未移动时保留菜单。
    const current = trigger.getBoundingClientRect();
    if (current.right !== rect.right || current.top !== rect.top || current.bottom !== rect.bottom) close();
  }, { capture: true, signal });
  window.addEventListener('resize', close, { signal });
}
