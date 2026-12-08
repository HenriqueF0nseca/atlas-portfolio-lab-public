'use client';

import Link from 'next/link';
import {useRef} from 'react';
import AtlasNavigation from './AtlasNavigation';
import AtlasThemeButton from './AtlasTheme';
import {usePortfolioPrivacy} from './PortfolioPrivacy';
import {usePathname} from 'next/navigation';

export default function AtlasHeader({hostedAccess}: {hostedAccess: boolean}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const {hidden, setHidden} = usePortfolioPrivacy();
  const pathname = usePathname();
  function closeMenu() {
    if (menu.current) menu.current.open = false;
  }
  return <header className="atlas-header">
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
        <form method="post" action="/sair">
          <button type="submit">Terminar sessão</button>
        </form>
      </div>
    </details>}
  </header>;
}
