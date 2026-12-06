'use client';

import {useEffect, useSyncExternalStore} from 'react';

const storageKey = 'atlas.theme';
const changeEvent = 'atlas:themechange';
type Theme = 'light' | 'dark';

export function AtlasThemeBootstrap() {
  const script = `try {
    document.documentElement.dataset.theme = localStorage.getItem(${JSON.stringify(storageKey)}) === 'dark' ? 'dark' : 'light';
  } catch {}`;
  return <script dangerouslySetInnerHTML={{__html: script}}/>;
}

function currentTheme(): Theme {
  return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function subscribe(onChange: () => void) {
  window.addEventListener(changeEvent, onChange);
  return () => window.removeEventListener(changeEvent, onChange);
}

function applyTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  window.dispatchEvent(new Event(changeEvent));
}

export function useAtlasTheme() {
  return useSyncExternalStore(subscribe, currentTheme, (): Theme => 'light');
}

export default function AtlasThemeButton() {
  const dark = useAtlasTheme() === 'dark';
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.storageArea === localStorage && (event.key === storageKey || event.key === null)) {
        applyTheme(event.newValue === 'dark' ? 'dark' : 'light');
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, []);

  function toggle() {
    const theme = currentTheme() === 'dark' ? 'light' : 'dark';
    applyTheme(theme);
    try { localStorage.setItem(storageKey, theme); } catch {}
  }

  const label = dark ? 'Modo claro' : 'Modo escuro';
  return <button className="atlas-theme-button" type="button" aria-label={label} title={label} onClick={toggle}>
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {dark ? <><circle cx="12" cy="12" r="4"/>
        <path d="M12 2v2m0 16v2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M2 12h2m16 0h2M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42"/></> :
        <path d="M20.9 13.4A9 9 0 0 1 10.6 3.1a9 9 0 1 0 10.3 10.3Z"/>}
    </svg>
    <span aria-hidden="true">{label}</span>
  </button>;
}
