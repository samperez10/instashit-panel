import { useCallback, useEffect, useState } from 'react';

export type ThemeChoice = 'dark' | 'light' | 'system';
export type ResolvedTheme = 'dark' | 'light';

const STORAGE_KEY = 'instabox-theme';
const themeColor = { dark: '#110e0a', light: '#f1ece0' } as const;

export function readTheme(): ThemeChoice {
  try {
    const value = localStorage.getItem(STORAGE_KEY);
    if (value === 'dark' || value === 'light' || value === 'system') return value;
  } catch { /* private mode or blocked storage */ }
  return 'dark';
}

export function resolvedTheme(choice: ThemeChoice): ResolvedTheme {
  if (choice !== 'system') return choice;
  try { return window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'; }
  catch { return 'dark'; }
}

export function applyTheme(choice: ThemeChoice, suppressTransitions = true) {
  const root = document.documentElement;
  const mode = resolvedTheme(choice);
  if (suppressTransitions) {
    root.classList.add('theme-switching');
    void root.offsetWidth;
  }
  root.dataset.theme = mode;
  root.dataset.themeChoice = choice;
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColor[mode]);
  if (suppressTransitions) {
    requestAnimationFrame(() => requestAnimationFrame(() => root.classList.remove('theme-switching')));
  }
}

export function useTheme() {
  const [choice, setChoiceState] = useState<ThemeChoice>(readTheme);
  const setTheme = useCallback((next: ThemeChoice) => {
    try { localStorage.setItem(STORAGE_KEY, next); } catch { /* storage is optional */ }
    setChoiceState(next);
    applyTheme(next);
  }, []);
  useEffect(() => {
    applyTheme(choice);
    if (choice !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: light)');
    const onChange = () => applyTheme('system');
    media.addEventListener?.('change', onChange);
    return () => media.removeEventListener?.('change', onChange);
  }, [choice]);
  const cycle = useCallback(() => setTheme(choice === 'dark' ? 'light' : choice === 'light' ? 'system' : 'dark'), [choice, setTheme]);
  return { choice, mode: resolvedTheme(choice), setTheme, cycle };
}
