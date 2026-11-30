import { T3_PALETTES } from './ui/t3-palettes.js';
import { SCREEN_PALETTE } from './ui/screen-palette.js';

export type Appearance = 'light' | 'dark' | 'system';
export interface ThemePreferences {
  readonly theme: string;
  readonly appearance: Appearance;
}

export const THEME_STORAGE_KEY = 'kamkmchess.theme.v1';
const DEFAULTS: ThemePreferences = { theme: SCREEN_PALETTE.id, appearance: 'dark' };

export function isAppearance(value: unknown): value is Appearance {
  return value === 'light' || value === 'dark' || value === 'system';
}

export function readThemePreferences(): ThemePreferences {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(THEME_STORAGE_KEY) ?? 'null');
    if (typeof saved !== 'object' || saved === null) return DEFAULTS;
    const theme: unknown = Reflect.get(saved, 'theme');
    const appearance: unknown = Reflect.get(saved, 'appearance');
    return {
      theme: typeof theme === 'string' && T3_PALETTES.some(palette => palette.id === theme) ? theme : DEFAULTS.theme,
      appearance: isAppearance(appearance) ? appearance : DEFAULTS.appearance,
    };
  } catch {
    return DEFAULTS;
  }
}

export function saveThemePreferences(preferences: ThemePreferences): void {
  try { window.localStorage.setItem(THEME_STORAGE_KEY, JSON.stringify(preferences)); }
  catch { /* Theme changes still work when browser storage is unavailable. */ }
}

/** Mixes two #rrggbb colours in sRGB, like `color-mix(in srgb, a weight, b)`; null for any other form. */
export function mixHex(a: string, b: string, weight: number): string | null {
  const parse = (value: string) => /^#[0-9a-f]{6}$/i.test(value)
    ? [1, 3, 5].map(start => Number.parseInt(value.slice(start, start + 2), 16))
    : null;
  const first = parse(a);
  const second = parse(b);
  if (!first || !second) return null;
  return '#' + first.map((channel, index) => Math.round(channel * weight + second[index]! * (1 - weight))
    .toString(16).padStart(2, '0')).join('');
}

/**
 * The page surfaces and edges are `color-mix()` of the palette (styles.css, theme-tokens.css).
 * Older webviews inside apps (Chrome before 111, Safari before 16.2) drop those values, and the
 * page loses every surface and border. There the same mixes are computed here and set inline.
 */
function applySurfaceFallback(root: HTMLElement, colors: Record<string, string>, resolved: 'light' | 'dark'): void {
  const names = ['--page', '--panel', '--panel-raised', '--edge', '--edge-strong'];
  if (typeof CSS === 'undefined' || CSS.supports('color', 'color-mix(in srgb, red, blue)')) return;
  for (const name of names) root.style.removeProperty(name);
  const ink = colors.text;
  const paper = colors.canvas;
  if (ink === undefined || paper === undefined) return;
  const weights: Record<string, number> = resolved === 'dark'
    ? { '--page': 0.11, '--panel': 0.06, '--panel-raised': 0.16, '--edge': 0.24, '--edge-strong': 0.40 }
    : { '--edge': 0.16, '--edge-strong': 0.34 };
  for (const [name, weight] of Object.entries(weights)) {
    const mixed = mixHex(ink, paper, weight);
    if (mixed) root.style.setProperty(name, mixed);
  }
}

/** Both entry points use the same palette roles before rendering their UI. */
export function applyTheme(preferences: ThemePreferences, systemDark: boolean): void {
  const palette = (T3_PALETTES.find(item => item.id === preferences.theme) ?? SCREEN_PALETTE) as {
    id: string;
    colors: Record<string, string>;
    variants?: Partial<Record<'dark' | 'light', Record<string, string>>>;
  };
  const resolved = preferences.appearance === 'system' ? (systemDark ? 'dark' : 'light') : preferences.appearance;
  const colors = palette.variants?.[resolved] ?? palette.colors;
  const root = document.documentElement;
  for (const [key, value] of Object.entries(colors)) {
    root.style.setProperty('--t3-' + key.replace(/[A-Z]/g, letter => '-' + letter.toLowerCase()), value);
  }
  const aliases: Record<string, string> = {
    paper: 'canvas', surface: 'surface', ink: 'text', dim: 'textMuted', rule: 'border', green: 'accent',
    soft: 'secondary', focus: 'focus', warning: 'warningForeground', 'warning-bg': 'warningSurface',
    error: 'errorForeground', 'error-bg': 'errorSurface',
  };
  for (const [alias, role] of Object.entries(aliases)) {
    const value = colors[role];
    if (value !== undefined) root.style.setProperty('--' + alias, value);
  }
  applySurfaceFallback(root, colors, resolved);
  root.dataset.theme = palette.id;
  root.dataset.appearance = resolved;
  root.style.colorScheme = resolved;
  document.body.dataset.theme = resolved;
}
