/**
 * v2.0 视图偏好（浅色 ↔ 深色双态主题 + 表格舒适 / 紧凑密度 + 左侧栏显隐/宽度/折叠态）。
 * 独立存放于 `labstoich.ui.view.v2`，绝不触碰受备份与恢复协议强校验的 `labstoich.ui.preferences.v1`。
 */

export const VIEW_PREFS_KEY = 'labstoich.ui.view.v2';

export type ResolvedTheme = 'light' | 'dark';
export type ThemePreference = ResolvedTheme | 'system';
export type DensityPreference = 'comfortable' | 'compact';

export const MIN_SIDEBAR_WIDTH = 220;
export const MAX_SIDEBAR_WIDTH = 380;
export const DEFAULT_SIDEBAR_WIDTH = 248;

interface ViewPrefs {
  readonly theme: ResolvedTheme | null;
  readonly density: DensityPreference;
  readonly sidebarHidden: boolean;
  readonly sidebarWidth: number;
  readonly sidebarCollapsed: readonly string[];
}

const DEFAULTS: ViewPrefs = {
  theme: null,
  density: 'comfortable',
  sidebarHidden: false,
  sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
  sidebarCollapsed: [],
};

let current: ViewPrefs = DEFAULTS;
let initialized = false;
const listeners = new Set<() => void>();

function isResolvedTheme(value: unknown): value is ResolvedTheme {
  return value === 'light' || value === 'dark';
}

function isDensity(value: unknown): value is DensityPreference {
  return value === 'comfortable' || value === 'compact';
}

export function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

function readCollapsed(value: unknown): readonly string[] {
  if (!Array.isArray(value)) return DEFAULTS.sidebarCollapsed;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.length > 0 && item.length <= 256 && !out.includes(item)) {
      out.push(item);
    }
  }
  return out;
}

function readPrefs(): ViewPrefs {
  try {
    const raw = window.localStorage.getItem(VIEW_PREFS_KEY);
    if (!raw) return DEFAULTS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULTS;
    const record = parsed as Record<string, unknown>;
    return {
      theme: isResolvedTheme(record['theme']) ? record['theme'] : null,
      density: isDensity(record['density']) ? record['density'] : DEFAULTS.density,
      sidebarHidden: record['sidebarHidden'] === true,
      sidebarWidth: typeof record['sidebarWidth'] === 'number'
        ? clampSidebarWidth(record['sidebarWidth'])
        : DEFAULTS.sidebarWidth,
      sidebarCollapsed: readCollapsed(record['sidebarCollapsed']),
    };
  } catch {
    return DEFAULTS;
  }
}

function writePrefs(prefs: ViewPrefs): void {
  try {
    window.localStorage.setItem(VIEW_PREFS_KEY, JSON.stringify({
      version: 2,
      ...(prefs.theme ? { theme: prefs.theme } : {}),
      density: prefs.density,
      sidebarHidden: prefs.sidebarHidden,
      sidebarWidth: prefs.sidebarWidth,
      sidebarCollapsed: prefs.sidebarCollapsed,
    }));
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
  if (current.theme !== null) return current.theme;
  return systemPrefersDark() ? 'dark' : 'light';
}

function applyToDocument(): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  const theme = resolvedTheme();
  root.dataset['theme'] = theme;
  root.dataset['themeMode'] = theme;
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
      if (current.theme === null) {
        applyToDocument();
        notify();
      }
    });
  }
}

export function getThemePreference(): ResolvedTheme {
  return resolvedTheme();
}

export function setThemePreference(theme: ThemePreference): void {
  current = { ...current, theme: theme === 'system' ? null : theme };
  writePrefs(current);
  applyToDocument();
  notify();
}

export function toggleThemePreference(): ResolvedTheme {
  const next: ResolvedTheme = resolvedTheme() === 'dark' ? 'light' : 'dark';
  setThemePreference(next);
  return next;
}

export const cycleThemePreference = toggleThemePreference;

export function themeLabel(theme: ThemePreference = resolvedTheme()): string {
  const actual = theme === 'system' ? resolvedTheme() : theme;
  return actual === 'dark' ? '深色模式' : '浅色模式';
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

export function getSidebarHidden(): boolean {
  return current.sidebarHidden;
}

export function setSidebarHidden(hidden: boolean): void {
  if (current.sidebarHidden === hidden) return;
  current = { ...current, sidebarHidden: hidden };
  writePrefs(current);
}

export function getSidebarWidth(): number {
  return current.sidebarWidth;
}

export function setSidebarWidth(width: number): void {
  const clamped = clampSidebarWidth(width);
  if (current.sidebarWidth === clamped) return;
  current = { ...current, sidebarWidth: clamped };
  writePrefs(current);
}

export function getSidebarCollapsed(): readonly string[] {
  return current.sidebarCollapsed;
}

export function isSidebarCollapsed(key: string): boolean {
  return current.sidebarCollapsed.includes(key);
}

export function toggleSidebarCollapsed(key: string): boolean {
  const exists = current.sidebarCollapsed.includes(key);
  const next = exists
    ? current.sidebarCollapsed.filter((item) => item !== key)
    : [...current.sidebarCollapsed, key];
  current = { ...current, sidebarCollapsed: next };
  writePrefs(current);
  return !exists;
}

export function subscribeViewTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
