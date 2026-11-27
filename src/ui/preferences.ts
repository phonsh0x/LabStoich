/**
 * 界面偏好：与列布局分开保存，避免影响已有的 layout 版本与校验。
 * 只保存可丢失的显示偏好，读取失败一律回落到默认值。
 */

export const PREFERENCES_KEY = 'labstoich.ui.preferences.v1';

export interface UiPreferences {
  readonly searchCollapsed: boolean;
}

const DEFAULTS: UiPreferences = { searchCollapsed: false };

function read(): UiPreferences {
  try {
    const raw = window.localStorage.getItem(PREFERENCES_KEY);
    if (!raw) return DEFAULTS;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULTS;
    const record = parsed as Record<string, unknown>;
    return { searchCollapsed: record['searchCollapsed'] === true };
  } catch {
    return DEFAULTS;
  }
}

let current: UiPreferences = read();
let writable = false;
export function setPreferencesWritable(allowed: boolean): void { writable = allowed; }

export function reloadPreferencesFromStorage(): void { current = read(); }

export function restorePreferences(value: UiPreferences): void {
  current = value;
  window.dispatchEvent(new Event('labstoich:preferences-restored'));
}

export function preferences(): UiPreferences {
  return current;
}

export function setSearchCollapsed(collapsed: boolean): void {
  current = { ...current, searchCollapsed: collapsed };
  if (!writable) return;
  try {
    window.localStorage.setItem(PREFERENCES_KEY, JSON.stringify({ version: 1, ...current }));
  } catch {
    /* 存储不可用时保持内存状态。 */
  }
}
