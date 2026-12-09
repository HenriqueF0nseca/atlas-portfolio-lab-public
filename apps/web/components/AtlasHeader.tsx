'use client';

import Link from 'next/link';
import {useRef, useState, type FormEvent} from 'react';
import AtlasNavigation from './AtlasNavigation';
import AtlasThemeButton from './AtlasTheme';
import {usePortfolioPrivacy} from './PortfolioPrivacy';
import {usePathname} from 'next/navigation';

export default function AtlasHeader({hostedAccess}: {hostedAccess: boolean}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const [leaving, setLeaving] = useState(false);
  const [sessionError, setSessionError] = useState(false);
  const {hidden, setHidden} = usePortfolioPrivacy();
  const pathname = usePathname();
  function closeMenu() {
    if (menu.current) menu.current.open = false;
  }
  async function signOut(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (leaving) return;
    setLeaving(true);
    setSessionError(false);
    try {
      const response = await fetch('/sair', {method: 'POST', mode: 'same-origin',
        referrerPolicy: 'same-origin', redirect: 'manual'});
      if (response.type !== 'opaqueredirect') throw new Error('Falha ao terminar sessão');
      window.location.replace('/entrar');
    } catch {
      setSessionError(true);
      setLeaving(false);
    }
  }
  return <><header className="atlas-header">
    <details ref={menu} className="atlas-mobile-menu" onKeyDown={event => {
      if (event.key === 'Escape' && menu.current?.open) {
        closeMenu();
        menu.current.querySelector('summary')?.focus();
      }
    }}>
      <summary>Menu</summary>
      <AtlasNavigation onNavigate={closeMenu}/>
    </details>
    <Link className="atlas-header-home" href="/portfolio" onClick={closeMenu}>Atlas Portfolio Lab</Link>
    {hidden && pathname !== '/portfolio' && <button type="button" onClick={() => setHidden(false)}>Mostrar valores</button>}
    <Link className="atlas-header-search" href="/search" onClick={closeMenu}>Pesquisar ativos <kbd aria-hidden="true">Ctrl / ⌘ K</kbd></Link>
    <AtlasThemeButton/>
    {hostedAccess && <details className="atlas-session" onKeyDown={event => {
      if (event.key === 'Escape' && event.currentTarget.open) {
        event.currentTarget.open = false;
        event.currentTarget.querySelector('summary')?.focus();
      }
    }}>
      <summary>Sessão <span aria-hidden="true">⌄</span></summary>
      <div>
        <a href="/acesso">Gerir o meu acesso</a>
        <form method="post" action="/sair" onSubmit={signOut}>
          <button type="submit" disabled={leaving}>{leaving ? 'A terminar sessão…' : 'Terminar sessão'}</button>
        </form>
        {sessionError && <p role="alert">Não foi possível terminar sessão. Tenta novamente.</p>}
      </div>
    </details>}
  </header><AtlasNavigation compact onNavigate={closeMenu}/></>;
}
