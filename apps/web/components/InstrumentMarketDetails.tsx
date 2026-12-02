'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import {chartAmount} from './chartPresentation';
import ViewState from './ViewState';
import type {Instrument} from './useInstrumentSearch';

const lisbonTime = new Intl.DateTimeFormat('pt-PT', {timeStyle: 'short', timeZone: 'Europe/Lisbon'});
const tradingDate = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'medium', timeZone: 'UTC'});
type ListingStatus = {data: {status: 'active' | 'inactive' | 'unknown' | 'unsupported' | 'unavailable';
  last_trading_date?: string | null; warning?: string}; source: string; stale?: boolean};

export type PriceRanges = {
  session: {date: string; low: string | null; high: string | null} | null;
  trailing: {low: string; high: string; from: string; through: string; observations: number; partial: boolean} | null;
};

export function InstrumentPriceRanges({ranges, currency, timezone, source}: {
  ranges: PriceRanges; currency?: string; timezone?: string; source: string;
}) {
  const {session, trailing} = ranges;
  const amounts = (low: string, high: string) =>
    chartAmount(low, currency, {maximumFractionDigits: 8}) + ' – ' + chartAmount(high, currency, {maximumFractionDigits: 8});
  const dated = (day: string) => <time dateTime={day}>{tradingDate.format(Date.parse(day))}</time>;
  return <section aria-label="Amplitude de preço">
    <h3>Amplitude de preço</h3>
    <dl className="instrument-facts">
      <div><dt>Última sessão com fecho{session && <> · {dated(session.date)}</>}</dt>
        <dd>{session?.low != null && session.high != null ? amounts(session.low, session.high) : 'Indisponível'}</dd></div>
      <div><dt>52 semanas{trailing?.partial && ' · Cobertura parcial'}</dt>
        <dd>{trailing ? <>{amounts(trailing.low, trailing.high)}<br/>{dated(trailing.from)} a {dated(trailing.through)}
          {' · '}{trailing.observations} sessões com extremos</> : 'Histórico de máximos e mínimos insuficiente'}</dd></div>
    </dl>
    <p className="muted">Máximos e mínimos brutos da fonte {source}. Fuso da bolsa {timezone ?? 'indisponível'}.</p>
  </section>;
}

type MarketClose = {date: string; close: string; adjusted_close?: string};
type CloseReport = {data: MarketClose[]; ranges?: PriceRanges; source: string; stale?: boolean};

export function InstrumentCloseDetails({instrument}: {instrument: Instrument}) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{report?: CloseReport; error?: string}>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    const end = new Date();
    const start = new Date(end.getTime());
    start.setUTCDate(start.getUTCDate() - 364);
    const dates = new URLSearchParams({start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10)});
    api('instruments/' + encodeURIComponent(instrument.id) + '/prices?' + dates, {signal: controller.signal})
      .then(report => {if (!controller.signal.aborted) setState({report});})
      .catch(error => {if (!controller.signal.aborted) setState({error: error.message});});
    return () => controller.abort();
  }, [instrument.id, attempt, open]);
  const report = state?.report;
  const close = report?.data.at(-1);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Fechos e amplitude</summary>
    {open && (!state ? <ViewState kind="loading" title="A obter os fechos…"/> : state.error ?
      <ViewState kind="error" title="Fechos indisponíveis"><p>{state.error}</p>
        <button type="button" onClick={() => {setState(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
      </ViewState> : !close || !report ? <ViewState kind="empty" title="Sem fechos no período."/> : <>
        <p className="muted">{report.source} · Última sessão disponível em <time dateTime={close.date}>
          {tradingDate.format(Date.parse(close.date))}</time>{report.stale && ' · Cache desatualizada'}</p>
        <dl className="instrument-facts">
          <div><dt>Fecho bruto</dt><dd>{chartAmount(close.close, instrument.currency)}</dd></div>
          <div><dt>Fecho ajustado</dt><dd>{close.adjusted_close == null ? 'Indisponível' : chartAmount(close.adjusted_close, instrument.currency)}</dd></div>
        </dl>
        <p className="muted">A avaliação das posições usa o fecho bruto. A série ajustada acompanha os ajustes publicados pelo fornecedor.</p>
        {report.ranges && <InstrumentPriceRanges ranges={report.ranges} source={report.source}
          currency={instrument.currency} timezone={instrument.market_session?.timezone}/>}
      </>)}
  </details>;
}

export function MarketSessionDetails({session}: {session: Instrument['market_session']}) {
  if (!session) return null;
  return <dl className="instrument-facts">
    {session.timezone ? <div><dt>Fuso horário da bolsa</dt><dd>{session.timezone}</dd></div> :
      <div><dt>Fuso horário da bolsa</dt><dd>Calendário de sessões indisponível para esta bolsa.</dd></div>}
    {session.opens_at && session.closes_at && <div><dt>Sessão regular em hora de Lisboa</dt><dd>
      <time dateTime={session.opens_at}>{lisbonTime.format(Date.parse(session.opens_at))}</time>
      {' – '}<time dateTime={session.closes_at}>{lisbonTime.format(Date.parse(session.closes_at))}</time>
    </dd></div>}
    {!session.closes_at && session.previous_close && <div><dt>Último fecho de referência em Lisboa</dt><dd>
      <time dateTime={session.previous_close}>{lisbonTime.format(Date.parse(session.previous_close))}</time>
    </dd></div>}
  </dl>;
}

export function ListingTradingStatus({id}: {id: string}) {
  const [state, setState] = useState<{report?: ListingStatus; error?: string}>();
  useEffect(() => {
    const controller = new AbortController();
    api('instruments/' + encodeURIComponent(id) + '/listing-status', {signal: controller.signal})
      .then(report => {if (!controller.signal.aborted) setState({report});})
      .catch(error => {if (!controller.signal.aborted) setState({error: error.message});});
    return () => controller.abort();
  }, [id]);
  const report = state?.report;
  return <section aria-label="Estado de negociação">
    <h3>Estado de negociação</h3>
    {!state ? <p role="status">A consultar o estado…</p> : state.error ? <p role="status">{state.error}</p> : report && <>
      <p>{report.data.status === 'active' ? 'Ativo segundo o fornecedor' : report.data.status === 'inactive' ?
        'Inativo segundo o fornecedor' : report.data.warning}</p>
      {report.data.status === 'inactive' && <p>Última negociação disponível na fonte{' '}
        {report.data.last_trading_date ? <time dateTime={report.data.last_trading_date}>
          {tradingDate.format(Date.parse(report.data.last_trading_date))}
        </time> : 'indisponível'}</p>}
      <p className="muted">{report.source}{report.stale && ' · Cache desatualizada'}</p>
    </>}
  </section>;
}

const outcomeLabel = {available: 'Dados recebidos', empty: 'Sem dados para o pedido', quota: 'Limite de consultas atingido',
  access: 'Acesso recusado', no_coverage: 'Sem cobertura para o pedido',
  invalid_data: 'Resposta inválida', unavailable: 'Fornecedor indisponível'};
type Capability = {status: 'unsupported' | 'unconfigured' | 'unverified' | 'observed';
  coverage: {from: string; through: string; checked_at: string} | null;
  last_attempt?: {outcome: keyof typeof outcomeLabel; checked_at: string; using_cache: boolean} | null;
  last_available_at?: string | null; reference?: string | null};
const capabilities = {search: 'Pesquisa', eod: 'Fechos diários', fx: 'Câmbio', div: 'Dividendos',
  quote: 'Cotação', intraday: 'Barras de um minuto'};
const capabilityStatus = {unsupported: 'Fora do âmbito do adaptador', unconfigured: 'Fornecedor por configurar',
  unverified: 'Cobertura por confirmar', observed: 'Dados observados'};
const checkedAt = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Lisbon'});

export function MarketDataCapabilities({id}: {id: string}) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<{providers?: {source: string; categories: Partial<Record<keyof typeof capabilities, Capability>>}[];
    error?: string}>();
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api('instruments/' + encodeURIComponent(id) + '/data-capabilities', {signal: controller.signal})
      .then(report => {if (!controller.signal.aborted) setResult(report);})
      .catch(error => {if (!controller.signal.aborted) setResult({error: error.message});});
    return () => controller.abort();
  }, [id, open]);
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Cobertura de dados por fornecedor</summary>
    {open && (!result ? <p role="status">A consultar…</p> : result.error ? <p role="alert">{result.error}</p> :
      result.providers?.map(provider => <section key={provider.source}>
        <h3>{provider.source}</h3>
        <dl>{(Object.entries(provider.categories) as [keyof typeof capabilities, Capability][]).map(([key, item]) => <div key={key}>
          <dt>{capabilities[key]}{item.reference && ` (${item.reference})`}</dt>
          <dd>{capabilityStatus[item.status]}{item.coverage &&
            <> · {item.coverage.from} a {item.coverage.through}</>}
          {item.last_attempt && <>
            {' · '}{outcomeLabel[item.last_attempt.outcome]}{' em '}
            <time dateTime={item.last_attempt.checked_at}>{checkedAt.format(Date.parse(item.last_attempt.checked_at))}</time>
            {item.last_attempt.using_cache && ' · Dados em cache'}
          </>}
          </dd>
        </div>)}</dl>
      </section>))}
  </details>;
}
