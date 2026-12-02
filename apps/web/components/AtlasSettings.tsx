'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import ViewState from './ViewState';
import {chartDate} from './chartPresentation';
import AccountSelect, {type AccountOption} from './AccountSelect';

type Provider = {
  name: string; configured: boolean; rate_limited: boolean; last_success?: string;
  checks: Record<string, {status: string; checked_at: string; using_cache: boolean}>;
  alerts?: string[]; cache_hits?: number;
  quota_retry_at?: string | null; parallel_limit?: number; requests_by_category?: Record<string, number>;
  success_by_category?: Record<string, string>;
};
const categories: Record<string, string> = {
  eod: 'Fechos diários', quote: 'Cotações', intraday: 'Barras de um minuto', search: 'Pesquisa',
  div: 'Dividendos', splits: 'Splits', 'allocation-profile': 'Classificação e ETFs',
};
const outcomes: Record<string, string> = {
  available: 'Disponível', empty: 'Sem dados no último pedido', quota: 'Limite de pedidos atingido',
  access: 'Acesso recusado pelo fornecedor', unavailable: 'Falha temporária', no_coverage: 'Recurso fora da cobertura',
  invalid_data: 'Resposta inválida',
};

export default function AtlasSettings({hostedAccess}: {hostedAccess: boolean}) {
  const [accounts, setAccounts] = useState<AccountOption[]>();
  const [accountError, setAccountError] = useState('');
  const [health, setHealth] = useState<'pending' | 'online' | 'offline'>('pending');
  const [attempt, setAttempt] = useState(0);
  const [market, setMarket] = useState<Provider[]>();
  const [marketError, setMarketError] = useState(false);
  const [cache, setCache] = useState<{categories: {category: string; rows: number}[]; unmanaged_rows: number}>();
  const [saving, setSaving] = useState(false);
  const [change, setChange] = useState<{message: string; error?: boolean}>();
  const [initialAccount, setInitialAccount] = useState<string>();
  const [preferenceError, setPreferenceError] = useState('');

  useEffect(() => {
    let active = true;
    api('portfolios').then(data => {if (active) setAccounts(data);})
      .catch(error => {if (active) setAccountError(error.message);});
    api('portfolios/preferences').then(data => {if (active) {setInitialAccount(data.account); setPreferenceError('');}})
      .catch(error => {if (active) setPreferenceError(error.message);});
    api('health').then(data => {if (active) setHealth(data.status === 'ok' ? 'online' : 'offline');})
      .catch(() => {if (active) setHealth('offline');});
    api('market-health').then(data => {if (active) setMarket(data.providers);})
      .catch(() => {if (active) setMarketError(true);});
    api('market-cache').then(data => {if (active && Array.isArray(data?.categories)) setCache(data);})
      .catch(() => {if (active) setCache(undefined);});
    return () => {active = false;};
  }, [attempt]);

  async function updateAccount(id: string, update: {name: string} | {archived: boolean}) {
    if (saving) return;
    setSaving(true);
    setChange(undefined);
    try {
      const row: AccountOption = await api('portfolios/' + encodeURIComponent(id), {method: 'PATCH',
        headers: {'Content-Type': 'application/json'}, body: JSON.stringify(update)});
      setAccounts(previous => previous?.map(account => account.id === row.id ? row : account));
      if (row.archived_at) setInitialAccount(previous => previous === row.id ? 'aggregated' : previous);
      setChange({message: 'name' in update ? 'Nome guardado.' : row.archived_at ? 'Conta arquivada.' : 'Conta reativada.'});
    } catch (failure) {setChange({message: (failure as Error).message, error: true});}
    finally {setSaving(false);}
  }

  const activeAccounts = (accounts ?? []).filter(row => !row.archived_at);

  async function moveAccount(id: string, direction: -1 | 1) {
    if (saving) return;
    const ids = activeAccounts.map(row => row.id);
    const current = ids.indexOf(id);
    const target = current + direction;
    if (current === -1 || target < 0 || target >= ids.length) return;
    [ids[current], ids[target]] = [ids[target], ids[current]];
    setSaving(true);
    setChange(undefined);
    try {
      setAccounts(await api('portfolios/order', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ids})}));
      setChange({message: 'Ordem das contas guardada.'});
    } catch (failure) {setChange({message: (failure as Error).message, error: true});}
    finally {setSaving(false);}
  }

  async function saveInitialAccount(id: string) {
    if (saving) return;
    setSaving(true);
    setChange(undefined);
    try {
      const saved = await api('portfolios/preferences', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({account: id})});
      setInitialAccount(saved.account);
      setChange({message: 'Conta inicial guardada.'});
    } catch (failure) {setChange({message: (failure as Error).message, error: true});}
    finally {setSaving(false);}
  }

  return <>
    <h1>Definições</h1>
    {hostedAccess && <p><a href="/acesso">Gerir o meu acesso</a></p>}
    <div className="settings-layout">
    <section className="panel">
      <h2>Contas da carteira</h2>
      {initialAccount && <AccountSelect value={initialAccount} label="Conta inicial da Carteira" accounts={activeAccounts}
        disabled={saving || !accounts} onChange={id => void saveInitialAccount(id)}/>}
      {preferenceError && <p role="alert">{preferenceError}</p>}
      {accountError ? <ViewState kind="error" title="Contas indisponíveis"><p>{accountError}</p></ViewState> :
        !accounts ? <ViewState kind="loading" title="A obter contas…"/> :
        accounts.length ? <ul className="settings-accounts">{accounts.map(row => <li key={row.id}>
          <strong>{row.name}</strong>{row.archived_at && <p>Arquivada · Incluída no agregado</p>}
          <div className="settings-account-actions">
            <Link href={'/portfolio?account=' + encodeURIComponent(row.id)}>Carteira</Link>
            <Link href={'/transactions?account=' + encodeURIComponent(row.id)}>Transações</Link>
            <Link href={'/dividends?account=' + encodeURIComponent(row.id)}>Dividendos</Link>
          </div>
          <details key={row.name}>
            <summary>Renomear</summary>
            <form onSubmit={event => {
              event.preventDefault();
              void updateAccount(row.id, {name: String(new FormData(event.currentTarget).get('name')).trim()});
            }}>
              <label>Novo nome<input name="name" required maxLength={80} defaultValue={row.name} disabled={saving}/></label>
              <button disabled={saving}>Guardar nome</button>
            </form>
          </details>
          <button type="button" disabled={saving} onClick={() => void updateAccount(row.id, {archived: !row.archived_at})}>
            {row.archived_at ? 'Reativar conta' : 'Arquivar conta'}
          </button>
          {!row.archived_at && activeAccounts.length > 1 && <div className="settings-account-actions">
            <button type="button" aria-label={'Subir ' + row.name} disabled={saving || row.id === activeAccounts[0].id}
              onClick={() => void moveAccount(row.id, -1)}>Subir</button>
            <button type="button" aria-label={'Descer ' + row.name} disabled={saving || row.id === activeAccounts.at(-1)?.id}
              onClick={() => void moveAccount(row.id, 1)}>Descer</button>
          </div>}
        </li>)}</ul> : <ViewState kind="empty" title="Sem contas criadas."/>}
      {change && <p role={change.error ? 'alert' : 'status'}>{change.message}</p>}
    </section>
    <section className="panel settings-health">
      <h2>Estado do Atlas</h2>
      <div className={'settings-status settings-status-' + health} role="status">
        <strong>{health === 'online' ? 'Operacional' : health === 'offline' ? 'Ligação indisponível' : 'A verificar ligação…'}</strong>
        {health === 'online' && <p>API e base de dados disponíveis.</p>}
        {health === 'offline' && <p>Não foi possível ligar à API.</p>}
      </div>
      <button disabled={health === 'pending'} onClick={() => {
        setHealth('pending');
        setAccountError('');
        setMarketError(false);
        setAttempt(value => value + 1);
      }}>Verificar ligação</button>
    </section>
    <section className="panel settings-market">
      <h2>Dados de mercado</h2>
      {marketError ? <p role="status">Diagnóstico dos fornecedores indisponível.</p> : !market ?
        <p role="status">A obter estado dos fornecedores…</p> :
        market.map(provider => <section key={provider.name}>
          <h3>{provider.name}</h3>
          <p>{!provider.configured ? 'Por configurar' : provider.rate_limited ? 'Atualizações em pausa por limite de pedidos' : 'Configurado'}</p>
          {provider.quota_retry_at && <p>Pausa até <time dateTime={provider.quota_retry_at}>
            {chartDate(Date.parse(provider.quota_retry_at), true, true)}</time></p>}
          {provider.last_success && <p>Última consulta guardada · <time dateTime={provider.last_success}>
            {chartDate(Date.parse(provider.last_success), true, true)}</time></p>}
          <dl>{Object.entries(provider.checks).map(([category, check]) => <div key={category}>
            <dt>{categories[category] ?? category}</dt>
            <dd>{outcomes[check.status] ?? check.status}{check.using_cache && ' · Em cache'}</dd>
          </div>)}</dl>
          {Object.keys({...provider.success_by_category, ...provider.requests_by_category}).length > 0 && <details>
            <summary>Pedidos e últimas respostas por categoria</summary>
            <ul>{Object.keys({...provider.success_by_category, ...provider.requests_by_category}).sort().map(category => {
              const stamp = provider.success_by_category?.[category];
              return <li key={category}>{categories[category] ?? category} · {provider.requests_by_category?.[category] ?? 0} pedidos
                {' · '}{stamp ? <time dateTime={stamp}>{chartDate(Date.parse(stamp), true, true)}</time> : 'Sem resposta guardada'}
              </li>;
            })}</ul>
          </details>}
          {provider.parallel_limit && <p>Pedidos simultâneos por processo · até {provider.parallel_limit}</p>}
          {provider.cache_hits !== undefined && <p>Respostas em cache desde o arranque · {provider.cache_hits}</p>}
          {!!provider.alerts?.length && <p role="status">Falhas repetidas em {provider.alerts.map(category => categories[category] ?? category).join(', ')}.</p>}
        </section>)}
      {cache && <details>
        <summary>Registos em cache por categoria</summary>
        <ul>{cache.categories.map(({category, rows}) => <li key={category}>{categories[category] ?? category} · {rows}</li>)}
          {cache.unmanaged_rows > 0 && <li>Outros · {cache.unmanaged_rows}</li>}</ul>
      </details>}
      <details>
        <summary>Moedas suportadas</summary>
        <div className="market-table" role="region" aria-label="Suporte por moeda" tabIndex={0}>
        <table>
          <thead><tr><th scope="col">Moeda</th><th scope="col">Avaliação consolidada</th><th scope="col">Conversões de caixa</th><th scope="col">Comissões</th></tr></thead>
          <tbody>
            <tr><th scope="row">USD e EUR</th><td>Moeda de apresentação, com taxa datada nas conversões</td>
              <td>Montantes registados e referência datada quando disponível</td><td>Na moeda do ativo ou entre USD e EUR com taxa datada</td></tr>
            <tr><th scope="row">GBP</th><td>Avaliação diária com referência do BCE</td>
              <td>Montantes registados nas moedas originais</td><td>Na moeda do ativo</td></tr>
            <tr><th scope="row">Outras moedas</th><td>Sem avaliação consolidada</td>
              <td>Montantes registados nas moedas originais</td><td>Na moeda do ativo</td></tr>
          </tbody>
        </table>
        </div>
      </details>
    </section>
    </div>
  </>;
}
