'use client';

import Link from 'next/link';
import {Suspense} from 'react';
import {usePathname, useSearchParams} from 'next/navigation';

const groups = [
  {label: 'Investimentos', links: [['/portfolio', 'Carteira'], ['/performance', 'Desempenho'],
    ['/analysis', 'Análise'], ['/deep-dive', 'Deep Dive'], ['/dividends', 'Dividendos'], ['/transactions', 'Transações'],
    ['/movements', 'Movimentos de caixa']]},
  {label: 'Mercado', links: [['/search', 'Mercados / Pesquisa'], ['/watchlist', 'Watchlist']]},
  {label: 'Atlas', links: [['/personal-cash', 'Caixa pessoal'], ['/wealth', 'Património manual'], ['/planning', 'Planeamento'],
    ['/notifications', 'Notificações'], ['/settings', 'Definições']]},
];

export default function AtlasNavigation({onNavigate}: {onNavigate?: () => void}) {
  return <Suspense><NavigationLinks onNavigate={onNavigate}/></Suspense>;
}

function NavigationLinks({onNavigate}: {onNavigate?: () => void}) {
  const pathname = usePathname();
  const current = useSearchParams();
  const context = new URLSearchParams();
  for (const key of ['account', 'currency']) {
    const value = current.get(key);
    if (value) context.set(key, value);
  }
  const query = context.toString();
  return <nav className="atlas-navigation" aria-label="Navegação principal">
    {groups.map(group => <div className="atlas-nav-group" key={group.label}>
      <span>{group.label}</span>
      {group.links.map(([href, label]) => <Link key={href} href={query && group === groups[0] ? href + '?' + query : href} onClick={onNavigate}
        aria-current={pathname === href || (href === '/search' && pathname.startsWith('/instruments/')) ? 'page' : undefined}>
        {label}
      </Link>)}
    </div>)}
  </nav>;
}
