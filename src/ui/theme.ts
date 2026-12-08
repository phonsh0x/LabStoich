/**
 * v2.0 视图偏好（浅色 / 深色 / 跟随系统主题 + 表格舒适 / 紧凑密度）。
 * 独立存放于 `labstoich.ui.view.v2`，绝不触碰受备份与恢复协议强校验的 `labstoich.ui.preferences.v1`。
 */

export const VIEW_PREFS_KEY = 'labstoich.ui.view.v2';

export type ThemePreference = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';
export type DensityPreference = 'comfortable' | 'compact';

interface ViewPrefs {
  readonly theme: ThemePreference;
  readonly density: DensityPreference;
}

const DEFAULTS: ViewPrefs = {
  theme: 'light',
  density: 'comfortable',
};

let current: ViewPrefs = DEFAULTS;
let initialized = false;
const listeners = new Set<() => void>();

function isTheme(value: unknown): value is ThemePreference {
  return value === 'light' || value === 'dark' || value === 'system';
}

function isDensity(value: unknown): value is DensityPreference {
  return value === 'comfortable' || value === 'compact';
}

function readPrefs(): ViewPrefs {
  try {
    const raw = window.localStorage.getItem(VIEW_PREFS_KEY);
    if (!raw) return DEFAULTS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULTS;
    const record = parsed as Record<string, unknown>;
    return {
      theme: isTheme(record['theme']) ? record['theme'] : DEFAULTS.theme,
      density: isDensity(record['density']) ? record['density'] : DEFAULTS.density,
    };
  } catch {
    return DEFAULTS;
  }
}

function writePrefs(prefs: ViewPrefs): void {
  try {
    window.localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify({ version: 2, ...prefs }));
  } catch {
    /* 本地存储不可用时退回内存状态。 */
  }
}

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-color-scheme: dark)').matches;
}

export function resolvedTheme(): ResolvedTheme {
  if (current.theme === 'system') return systemPrefersDark() ? 'dark' : 'light';
  return current.theme;
}

function applyToDocument(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset['theme'] = resolvedTheme();
  root.dataset['themeMode'] = current.theme;
  if (current.density === 'compact') root.dataset['density'] = 'compact';
  else delete root.dataset['density'];
}

function notify(): void {
  for (const listener of listeners) listener();
}

export function initViewTheme(): void {
  if (initialized) {
    applyToDocument();
    return;
  }
  initialized = true;
  current = readPrefs();
  applyToDocument();
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    media.addEventListener('change', () => {
      if (current.theme === 'system') {
        applyToDocument();
        notify();
      }
    });
  }
}

export function getThemePreference(): ThemePreference {
  return current.theme;
}

export function setThemePreference(theme: ThemePreference): void {
  current = { ...current, theme };
  writePrefs(current);
  applyToDocument();
  notify();
}

export function cycleThemePreference(): ThemePreference {
  const next: ThemePreference = current.theme === 'light'
    ? 'dark'
    : current.theme === 'dark'
      ? 'system'
      : 'light';
  setThemePreference(next);
  return next;
}

export function themeLabel(theme: ThemePreference = current.theme): string {
  switch (theme) {
    case 'light': return '浅色模式';
    case 'dark': return '深色模式';
    case 'system': return `跟随系统（当前${resolvedTheme() === 'dark' ? '深色' : '浅色'}）`;
  }
}

export function getDensityPreference(): DensityPreference {
  return current.density;
}

export function setDensityPreference(density: DensityPreference): void {
  current = { ...current, density };
  writePrefs(current);
  applyToDocument();
  notify();
}

export function toggleDensityPreference(): DensityPreference {
  const next: DensityPreference = current.density === 'comfortable' ? 'compact' : 'comfortable';
  setDensityPreference(next);
  return next;
}

export function subscribeViewTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
