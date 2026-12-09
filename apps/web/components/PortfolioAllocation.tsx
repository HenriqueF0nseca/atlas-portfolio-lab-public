'use client';
import {displayCurrencies, displayCurrency} from './displayCurrency';

import Link from 'next/link';
import PageHeading from './PageHeading';
import {useEffect, useState} from 'react';
import {api} from './api';
import AccountRouteSelect from './AccountRouteSelect';
import {portfolioLink} from './portfolioLinks';
import {usePageQuery} from './usePageQuery';
import {allocationGroups, allocationModes, exposureCsv, fundDepth, type Listing, type Mode, type Profile} from './allocation';
import AllocationPositionDetail from './AllocationPositionDetail';
import AllocationContributions from './AllocationContributions';
import AllocationCosts from './AllocationCosts';
import {CompareEtfs} from './EtfResearch';

const allocationColors = ['violet', 'teal', 'blue', 'amber', 'rose'];
type Valuation = {positions?: Record<string, string>; data: {value: string; date: string}[]};
type Profiles = {profiles: Record<string, Profile>; unavailable: string[]; stale: string[]; source: string;
  identities?: Record<string, string>; listings?: Record<string, Listing>};

const missingReasons: Record<Mode, string> = {
  positions: 'Sem identificação do ativo.',
  kind: 'O fornecedor não identificou o tipo de ativo.',
  sector: 'Setor em falta ou composição do ETF incompleta.',
  industry: 'Indústria em falta ou composição do ETF incompleta.',
  country: 'País do emissor ou dos constituintes em falta.',
  listingCountry: 'Bolsa ou país de listagem em falta no catálogo.',
  region: 'Região em falta ou composição do ETF incompleta.',
  currency: 'Moeda de cotação em falta.',
  constituentCurrency: 'Falta a moeda do listing do constituinte ou parte da composição do ETF.',
  holdings: 'Composição indisponível, incompleta ou inconsistente.',
  capitalization: 'Posições diretas, parte não acionista ou classes de capitalização em falta no ETF.',
};

const definitions: Record<Mode, string> = {
  positions: 'Peso de cada posição pelo seu valor na data da avaliação.',
  kind: 'Tipo de instrumento indicado pelo fornecedor.',
  sector: 'Setor económico dos emitentes e da componente acionista dos ETFs.',
  industry: 'Indústria conhecida de cada emitente ou constituinte.',
  country: 'País reportado para o emissor ou para os constituintes do ETF.',
  listingCountry: 'País do mercado em que o instrumento está listado.',
  region: 'Região conhecida da componente acionista dos ETFs.',
  currency: 'Moeda de negociação de cada posição.',
  constituentCurrency: 'Moedas de cotação dos listings identificados na composição de cada ETF.',
  holdings: 'Posições diretas e empresas detidas indiretamente através de fundos.',
  capitalization: 'Classes relativas da EODHD, de Mega a Micro, aplicadas à componente acionista reportada dos ETFs.',
};

function Allocation({valuations, listings, value, currency, account, controls, loading, error, retry, asOf, evaluatedOn, deepDive}: {
  valuations?: Record<string, string>; listings?: Record<string, Listing>; value?: string;
  currency: string; account: string; controls: React.ReactNode; loading: boolean; error?: string; retry: () => void;
  asOf?: string; evaluatedOn?: string; deepDive: boolean;
}) {
  const {query, update} = usePageQuery();
  const requestedMode = query.get('agrupamento');
  const selectedMode = requestedMode && Object.hasOwn(allocationModes, requestedMode) ? requestedMode as Mode : 'positions';
  const mode: Mode = deepDive ? requestedMode === 'sector' ? 'sector' : 'holdings' : selectedMode;
  const expanded = query.get('grupo');
  const [preview, setPreview] = useState<{mode: Mode; label: string}>();
  const [profileResult, setProfileResult] = useState<{key: string; data?: Profiles; error?: string}>();
  const [exchanges, setExchanges] = useState<{data?: Record<string, string>; source?: string; fetched_at?: string; stale?: boolean; error?: string}>();
  const profileKey = account + ':' + (asOf ?? 'today') + ':' + Object.keys(valuations ?? {}).sort().join(',');
  const needsProfiles = mode !== 'positions' && mode !== 'currency' && Boolean(Object.keys(valuations ?? {}).length);
  useEffect(() => {
    if (!needsProfiles || profileResult?.key === profileKey) return;
    let active = true;
    api('portfolios/' + encodeURIComponent(account) + '/allocation-profiles' + (asOf ? '?as_of=' + asOf : ''))
      .then(data => { if (active) setProfileResult({key: profileKey, data}); })
      .catch(error => { if (active) setProfileResult({key: profileKey, error: error.message}); });
    return () => { active = false; };
  }, [account, asOf, needsProfiles, profileKey, profileResult?.key]);
  useEffect(() => {
    if (mode !== 'listingCountry' || exchanges) return;
    const controller = new AbortController();
    api('instruments/exchange-countries', {signal: controller.signal})
      .then(result => {if (!controller.signal.aborted) setExchanges(result);})
      .catch(error => {if (!controller.signal.aborted) setExchanges({error: error.message});});
    return () => controller.abort();
  }, [exchanges, mode]);
  const current = profileResult?.key === profileKey ? profileResult : undefined;
  const groups = allocationGroups(mode, valuations, {...listings, ...current?.data?.listings},
    current?.data?.profiles, current?.data?.identities, exchanges?.data);
  const total = groups.reduce((sum, group) => sum + group.amount, 0);
  const format = new Intl.NumberFormat('pt-PT', {style: 'currency', currency});
  let offset = 0;
  const segments = groups.map((group, index) => {
    const start = offset;
    offset += group.amount / total * 100;
    const color = group.label === 'Sem classificação' ? 'var(--text-muted)' :
      'var(--allocation-' + allocationColors[index % allocationColors.length] + ')';
    return {...group, color, start, end: offset};
  });
  const largest = segments.find(segment => segment.label !== 'Sem classificação');
  const selected = segments.find(segment => segment.label === expanded);
  const highlighted = selected ?? (preview?.mode === mode ? segments.find(segment => segment.label === preview.label) : undefined);
  const hasSelection = Boolean(selected);
  useEffect(() => {
    const saved = window.history.state?.atlasAllocationScroll;
    if (!hasSelection || saved?.group !== expanded || !Number.isFinite(saved?.top)) return;
    const frame = window.requestAnimationFrame(() => {
      const state = {...window.history.state};
      delete state.atlasAllocationScroll;
      window.history.replaceState(state, '');
      window.scrollTo({top: saved.top, behavior: 'instant'});
    });
    return () => window.cancelAnimationFrame(frame);
  }, [expanded, hasSelection]);
  const holdingNames = new Map(Object.values(current?.data?.profiles ?? {}).flatMap(profile =>
    profile.holdings.flatMap(holding => holding.name ? [[holding.ticker, holding.name] as const] : [])));
  const unclassified = segments.find(segment => segment.label === 'Sem classificação');
  const known = segments.filter(segment => segment.label !== 'Sem classificação');
  const unknownPercent = unclassified ? unclassified.end - unclassified.start : 0;
  const weight = (segment: {start: number; end: number}) => (segment.end - segment.start)
    .toLocaleString('pt-PT', {maximumFractionDigits: 1}) + '%';
  const toggleGroup = (label: string) => update({grupo: expanded === label ? undefined : label});
  function rememberGroupScroll() {
    window.history.replaceState({
      ...window.history.state,
      atlasAllocationScroll: {group: expanded, top: window.scrollY},
    }, '');
  }
  function downloadExposure() {
    if (!evaluatedOn) return;
    const url = URL.createObjectURL(new Blob([exposureCsv(groups, currency, evaluatedOn)], {type: 'text/csv;charset=utf-8'}));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = 'atlas-exposicao.csv';
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return <section className="panel portfolio-allocation" id="atribuicao">
    <div className="investment-filters">{controls}<label>Agrupar por
      <select value={mode} onChange={event => update({
        agrupamento: event.target.value === 'positions' ? undefined : event.target.value, grupo: undefined,
      })}>
        {Object.entries(allocationModes).filter(([key]) => !deepDive || key === 'holdings' || key === 'sector')
          .map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </label></div>
    {loading ? <p role="status">A obter alocação…</p> : error ? <div className="error">
      <p role="alert">{error}</p><button type="button" onClick={retry}>Tentar novamente</button>
    </div> : <>
    <h2>{deepDive ? mode === 'sector' ? 'Exposição por setor' : 'Exposição por empresa' : 'Atribuição'}</h2>
    <div className="allocation-layout">
    <div><div className="portfolio-ring" data-highlighted={Boolean(highlighted)}>
      {segments.length > 0 && <svg className="allocation-ring-slices" viewBox="0 0 100 100" role="group" aria-label="Fatias da atribuição">
        <circle className="allocation-ring-track" cx="50" cy="50" r="44" fill="none" strokeWidth="9" aria-hidden="true"/>
        {segments.map(segment => {
        const {label, color, start, end} = segment;
        const span = end - start;
        const gap = segments.length > 1 ? Math.min(.55, span * .18) : 0;
        return <circle key={label} cx="50" cy="50" r="44" pathLength="100" transform="rotate(-90 50 50)"
          className="allocation-ring-slice" data-active={highlighted?.label === label}
          fill="none" stroke={color} strokeDasharray={`${span - gap} 100`} strokeDashoffset={-start - gap / 2}
          role="button" tabIndex={0} aria-label={'Fatia ' + label} aria-pressed={selected?.label === label}
          aria-description={weight(segment) + ' · ' + format.format(segment.amount)}
          onPointerEnter={event => {if (event.pointerType === 'mouse') setPreview({mode, label});}}
          onPointerLeave={() => setPreview(undefined)}
          onClick={() => toggleGroup(label)} onKeyDown={event => {
            if (event.key !== 'Enter' && event.key !== ' ') return;
            event.preventDefault();
            toggleGroup(label);
          }}/>;
        })}
      </svg>}
      {highlighted ? <div className="allocation-ring-content" role="group" aria-label={selected ? 'Grupo selecionado' : 'Grupo sob o cursor'}>
        <span className="allocation-ring-label">{highlighted.label}</span>
        <strong>{weight(highlighted)}</strong>
        <span className="allocation-ring-label">{format.format(highlighted.amount)}</span>
      </div> : <div className="allocation-ring-content">
        <span className="allocation-ring-label">Valor das posições</span>
        <strong>{value !== undefined ? format.format(Number(value)) : '—'}</strong>
      </div>}
    </div>
    {largest && <p className="allocation-emphasis">Maior peso identificado <strong>{largest.label} · {weight(largest)}</strong></p>}
    {unclassified && <div className="allocation-emphasis allocation-unclassified">
      <p>Sem classificação <strong>{weight(unclassified)}</strong> · {format.format(unclassified.amount)}</p>
      <p className="muted">{missingReasons[mode]}</p>
    </div>}
    </div>
    <div className="allocation-list">
    <p className="muted">{definitions[mode]}</p>
    {mode === 'holdings' && <p className="muted">Até {fundDepth} níveis de fundos com composição observada. Cadeias cíclicas ou incompletas ficam sem classificação.</p>}
    {mode === 'holdings' && total > 0 && current?.data && <>
      {deepDive && <figure className="allocation-coverage" aria-label="Cobertura da exposição">
        <figcaption>Cobertura da exposição</figcaption>
        <div className="allocation-coverage-track" aria-hidden="true"><div style={{width: (100 - unknownPercent) + '%'}}/></div>
        <div className="allocation-coverage-labels">
          <span>{weight({start: unknownPercent, end: 100})} identificados</span>
          <span>{weight({start: 0, end: unknownPercent})} sem classificação</span>
        </div>
        {evaluatedOn && <p className="muted">Avaliação de <time dateTime={evaluatedOn}>{evaluatedOn}</time> · {currency}</p>}
      </figure>}
      <figure className="allocation-concentration" aria-label="Concentração por ativo">
        <figcaption>Concentração por ativo</figcaption>
        {[[known[0]?.amount ?? 0, 'Maior ativo'], [known.slice(0, 5).reduce((sum, row) => sum + row.amount, 0), 'Cinco maiores'],
          [unclassified?.amount ?? 0, 'Peso desconhecido']].map(([amount, label]) => {
          const ratio = Number(amount) / total;
          return <label key={label}>
            <span>{label}</span><strong>{weight({start: 0, end: ratio * 100})}</strong>
            <meter min={0} max={1} value={ratio}/>
          </label>;
        })}
      </figure>
      {evaluatedOn && <button type="button" onClick={downloadExposure}>Exportar exposição consolidada em CSV</button>}
    </>}
    {mode === 'listingCountry' && (!exchanges ? <p role="status">A obter o catálogo de bolsas…</p> :
      exchanges.error ? <div><p role="alert">{exchanges.error}</p>
        <button type="button" onClick={() => setExchanges(undefined)}>Repetir consulta de bolsas</button></div> :
        <p className="muted">{exchanges.source} · Catálogo de bolsas{exchanges.fetched_at && ' · Consulta em ' +
          exchanges.fetched_at.slice(0, 10)}{exchanges.stale && ' · Cache desatualizada'}</p>)}
    {needsProfiles && !current && <p role="status">A obter classificações…</p>}
    {needsProfiles && current?.error && <div><p role="alert">{current.error}</p>
      <button type="button" onClick={() => setProfileResult(undefined)}>Repetir consulta da composição</button></div>}
    {needsProfiles && current?.data && <p className="muted">
      {current.data.source}{current.data.stale.length > 0 && ' · Cache desatualizada'}
      {current.data.unavailable.length > 0 && (asOf ? ' · Sem composição arquivada à data para ' : ' · Sem classificação para ') +
        current.data.unavailable.join(', ')}
    </p>}
    {(mode === 'holdings' || mode === 'region') && <p className="muted">A composição usa os pesos disponíveis. A parte em falta fica sem classificação.</p>}
    {current?.data && ['sector', 'industry', 'country', 'region', 'capitalization'].includes(mode) && <details>
      <summary>Origem e data das classificações</summary>
      <ul>{Object.entries(current.data.profiles).map(([ticker, profile]) => <li key={ticker}>
        {ticker} · {current.data!.source} · {profile.provider_updated_at ? 'Atualização do fornecedor em ' + profile.provider_updated_at :
          profile.observed_on ? 'Composição observada em ' + profile.observed_on :
          profile.fetched_at ? 'Consulta em ' + profile.fetched_at.slice(0, 10) : 'Data indisponível'}
      </li>)}</ul>
    </details>}
    {current?.data && mode !== 'positions' && mode !== 'currency' && <details>
      <summary>Data e cobertura da composição dos ETFs</summary>
      <ul>{Object.entries(current.data.profiles).filter(([, profile]) => profile.kind?.toUpperCase() === 'ETF').map(([id, profile]) => {
        const reported = Number(profile.holdings_weight ?? profile.holdings.reduce((sum, row) => sum + Number(row.weight), 0));
        return <li key={id}>
          <strong>{id}</strong> · {profile.holdings.length}{profile.holdings_total ? ' de ' + profile.holdings_total : ''} constituintes
          {' · '}{reported.toLocaleString('pt-PT', {maximumFractionDigits: 2})}% do peso reportado
          {profile.holdings_scope === 'top_10' && ' · Fonte limitada às 10 maiores posições'}
          {profile.observed_on ? ' · Composição observada em ' + profile.observed_on : ' · Data da composição indisponível'}
          {profile.provider_updated_at && ' · Perfil atualizado em ' + profile.provider_updated_at}
          {reported < 100 && ' · ' + (100 - reported).toLocaleString('pt-PT', {maximumFractionDigits: 2}) + '% sem classificação'}
        </li>;
      })}</ul>
    </details>}
    {segments.length > 0 && <div className="allocation-list-title"><span>Grupo</span><span>Peso</span><span>Valor</span></div>}
    {segments.length ? <ul className="allocation-groups">{segments.map(({label, amount, start, end, color, positions, direct, indirect, paths}) => <li key={label}>
      <div className="allocation-group-row" data-active={highlighted?.label === label}
        onPointerEnter={event => {if (event.pointerType === 'mouse') setPreview({mode, label});}}
        onPointerLeave={() => setPreview(undefined)}>
        <span className="allocation-dot" style={{background: color}} aria-hidden="true"/>
        <button aria-expanded={expanded === label} onClick={() => toggleGroup(label)}>
          {mode === 'holdings' && holdingNames.has(label) ? `${holdingNames.get(label)} · ${label}` : label}
        </button>
        <b>{(end - start).toLocaleString('pt-PT', {maximumFractionDigits: 1})}%</b>
        <span>{format.format(amount)}</span>
      </div>
      {expanded === label && mode === 'positions' && evaluatedOn && <>
        <Link href={'/instruments/' + encodeURIComponent(label) + '?' + new URLSearchParams({account, currency})}
          onNavigate={rememberGroupScroll}>Ficha de {label}</Link>
        <AllocationPositionDetail key={[account, label, currency, evaluatedOn].join(':')} symbol={label}
          account={account} currency={currency} asOf={evaluatedOn}/>
      </>}
      {expanded === label && mode === 'sector' && <p>Direto · {format.format(direct)} · Via ETF · {format.format(indirect)}</p>}
      {expanded === label && mode === 'holdings' && label !== 'Sem classificação' &&
        <dl className="allocation-exposure-breakdown">
          <div><dt>Posição direta</dt><dd>{format.format(direct)}</dd></div>
          <div><dt>Via ETFs</dt><dd>{format.format(indirect)}</dd></div>
        </dl>}
      {expanded === label && mode === 'holdings' && paths.some(path => path.funds.length > 0) && <details>
        <summary>Cadeias de fundos ({paths.filter(path => path.funds.length > 0).length})</summary>
        {label !== 'Sem classificação' && paths.filter(path => path.funds.length > 0).length > 1 &&
          <p>A exposição indireta a esta empresa surge em várias cadeias.</p>}
        <ul>{paths.filter(path => path.funds.length > 0).map((path, index) => <li key={index}>
          {path.funds.map(fund => fund.ticker + (fund.observedOn ? ' (' + fund.observedOn + ')' : '')).join(' → ')}
          {' · '}{path.ticker} · {format.format(path.amount)}
        </li>)}</ul>
      </details>}
      {expanded === label && mode !== 'positions' && <ul className="allocation-contributors">
        {[...positions].sort((a, b) => b[1] - a[1]).map(([ticker, contribution]) => <li key={ticker}>
          <Link href={'/instruments/' + encodeURIComponent(ticker) + '?' + new URLSearchParams({account, currency})}
            onNavigate={rememberGroupScroll}>{ticker}
            {mode === 'holdings' && (current?.data?.profiles[ticker]?.kind?.toUpperCase() === 'ETF' ? ' · via ETF' : ' · posição direta')}</Link>
          <span>{format.format(contribution)}</span>
        </li>)}
      </ul>}
    </li>)}</ul> : <p className="muted">Sem posições avaliadas para atribuir.</p>}
    </div></div></>}
  </section>;
}

export default function PortfolioAnalysis({account = 'aggregated', initialCurrency = 'USD', deepDive = false}: {
  account?: string; initialCurrency?: string; deepDive?: boolean;
}) {
  const {query, update} = usePageQuery();
  const selectedCurrency = query.get('currency');
  const currency = displayCurrency(selectedCurrency) ?? initialCurrency;
  const [attempt, setAttempt] = useState(0);
  const requestedDate = query.get('as_of') ?? '';
  const asOf = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate) ? requestedDate : undefined;
  const key = [currency, asOf ?? 'today', account, attempt].join(':');
  const [result, setResult] = useState<{key: string; valuation?: Valuation; listings?: Record<string, Listing>; error?: string}>();
  useEffect(() => {
    let active = true;
    const path = 'portfolios/' + encodeURIComponent(account);
    Promise.all([api(path + '/history?currency=' + currency + (asOf ? '&start=' + asOf + '&end=' + asOf : '')),
      api(path + '/positions' + (asOf ? '?as_of=' + asOf : ''))])
      .then(([valuation, listings]) => { if (active) setResult({key, valuation, listings}); })
      .catch(error => { if (active) setResult({key, error: error.message}); });
    return () => { active = false; };
  }, [account, currency, asOf, key]);
  const valuation = result?.key === key ? result.valuation : undefined;
  const context = new URLSearchParams({account, currency, ...(asOf ? {as_of: asOf} : {})});
  const route = deepDive ? '/deep-dive' : '/analysis';
  return <>
    <PageHeading title={deepDive ? 'Deep Dive' : 'Análise'}
      back={deepDive ? '/analysis?' + context : portfolioLink('/portfolio', account, currency)}>
      {!deepDive && <Link className="button" href={'/deep-dive?' + context}>Abrir Deep Dive</Link>}
    </PageHeading>

    <Allocation account={account} currency={currency} valuations={valuation?.positions} listings={result?.listings}
      evaluatedOn={valuation?.data.at(-1)?.date}
      value={valuation?.data.at(-1)?.value} loading={result?.key !== key} error={result?.error}
      retry={() => setAttempt(value => value + 1)} asOf={asOf} deepDive={deepDive}
      controls={<><AccountRouteSelect account={account} route={route} currency={currency}/>
        <label>Moeda de avaliação<select value={currency} onChange={event => update({currency: event.target.value})}>
          {displayCurrencies.map(unit => <option key={unit}>{unit}</option>)}
        </select></label>
        <label>Data da análise<input type="date" value={asOf ?? ''} max={new Date().toISOString().slice(0, 10)}
          onChange={event => update({as_of: event.target.value || undefined})}/></label>
        {asOf && <button type="button" onClick={() => update({as_of: undefined})}>Voltar a hoje</button>}
      </>}/>
    {!deepDive && <section className="panel">
      <AllocationCosts key={'costs:' + key} account={account} currency={currency} asOf={asOf}/>
      <AllocationContributions key={key} account={account} currency={currency} end={asOf ?? new Date().toISOString().slice(0, 10)}/>
      <CompareEtfs/>
    </section>}
  </>;
}
