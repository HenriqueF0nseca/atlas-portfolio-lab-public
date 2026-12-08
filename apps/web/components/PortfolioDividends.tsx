'use client';
import {usePortfolioPrivacy} from './PortfolioPrivacy';

import PageHeading from './PageHeading';
import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {ReceivedDividends, DividendProjection} from './DividendCash';
import DividendMonths from './DividendMonths';
import DividendMetrics from './DividendMetrics';
import DividendPaymentCalendar from './DividendPaymentCalendar';
import DividendDashboard from './DividendDashboard';
import {DividendMonthComparison, DividendQuarters} from './DividendCalendarTotals';
import AccountRouteSelect from './AccountRouteSelect';
import {portfolioLink} from './portfolioLinks';
import ViewState from './ViewState';
import {usePageQuery} from './usePageQuery';
import {annualDividendTotals, dividendDate, dividendDistributionLabel, dividendEventHref, dividendMoney, dividendMonthKey, dividendMonthName,
  dividendMonthsForEvents, DividendCoverage, DividendEntries, DividendFilters, DividendTotals, type DividendEntry,
  type DistributionType, type MonthlyDividends} from './DividendPresentation';

type Dividend = {
  instrument: string; date: string; payment_date: string | null;
  record_date?: string | null; event_key?: string; source?: string; period?: string | null; distribution_type?: DistributionType;
  declared_at?: string | null; amount_per_share?: string | null;
  eligible_as_of?: string; received_amount?: string | null; recorded_gross?: string | null; gross_difference?: string | null;
  quantity: string; gross_estimate: string | null; currency: string | null;
};
type Calendar = {data: Dividend[]; monthly?: MonthlyDividends;
  source: string; unavailable: string[]; stale: boolean};

function DividendOverview({account, year, currentYear, hidden, showView}: {
  account: string; year: number; currentYear: number; hidden: boolean;
  showView: (view: 'received' | 'projection') => void;
}) {
  type Scheduled = {instrument: string; payment_date: string | null};
  type Forecast = {scheduled?: Scheduled[]; stale?: boolean; calendar_unavailable?: string[]};
  const [paid, setPaid] = useState<{totals?: Record<string, string>; failed?: boolean}>();
  const [forecast, setForecast] = useState<Forecast & {failed?: boolean}>();
  useEffect(() => {
    let active = true;
    const root = 'portfolios/' + encodeURIComponent(account) + '/';
    const range = new URLSearchParams({start: year + '-01-01'});
    if (year < currentYear) range.set('end', year + '-12-31');
    api(root + 'dividend-payments?' + range).then(data => {if (active) setPaid(data);})
      .catch(() => {if (active) setPaid({failed: true});});
    api(root + 'dividend-projection').then(data => {if (active) setForecast(data);})
      .catch(() => {if (active) setForecast({failed: true});});
    return () => {active = false;};
  }, [account, year, currentYear]);
  const today = new Date().toLocaleDateString('sv-SE', {timeZone: 'Europe/Lisbon'});
  const upcoming = (forecast?.scheduled ?? []).flatMap(event =>
    event.payment_date && event.payment_date >= today
      ? [{instrument: event.instrument, date: event.payment_date}] : [])
    .sort((left, right) => left.date.localeCompare(right.date));
  const next = upcoming[0];
  const instruments = next ? [...new Set(upcoming.filter(event => event.date === next.date).map(event => event.instrument))] : [];
  return <section className="dividend-overview" aria-label="Resumo de dividendos">
    <div>
      <DividendTotals title={'Total líquido recebido em ' + year} totals={paid?.totals} hidden={hidden}/>
      {!paid ? <small>A obter pagamentos…</small> : paid.failed ? <small>Pagamentos indisponíveis.</small> :
        !Object.keys(paid.totals ?? {}).length && <small>Sem pagamentos registados.</small>}
      <button type="button" className="dividend-overview-link" onClick={() => showView('received')}>Ver recebidos</button>
    </div>
    <div>
      <dl className="dividend-totals">
        <dt>Próximo pagamento anunciado</dt>
        <dd>{next ? <strong><time dateTime={next.date}>{dividendDate(next.date)}</time></strong> : '—'}</dd>
      </dl>
      {next && <small>{instruments.join(', ')} · EODHD</small>}
      {!forecast ? <small>A obter anúncios…</small> : forecast.failed ? <small>Calendário indisponível.</small> :
        !next && <small>Sem datas futuras anunciadas na fonte.</small>}
      {!!forecast?.calendar_unavailable?.length && <small>Cobertura parcial.</small>}
      {forecast?.stale && <small>Dados em cache desatualizados.</small>}
      <button type="button" className="dividend-overview-link" onClick={() => showView('projection')}>Ver previsão</button>
    </div>
  </section>;
}

export default function PortfolioDividends({hidden: hiddenLocally = false, account = 'aggregated', currency}: {
  hidden?: boolean; account?: string; currency?: string;
}) {
  const hidden = usePortfolioPrivacy().hidden || hiddenLocally;
  const currentYear = new Date().getFullYear();
  const {query, update} = usePageQuery();
  const requestedYear = Number(query.get('year'));
  const year = Number.isInteger(requestedYear) && requestedYear >= currentYear - 9 && requestedYear <= currentYear
    ? requestedYear : currentYear;
  const requestedView = query.get('view');
  const mode = requestedView === 'received' || requestedView === 'projection' || requestedView === 'declared' ||
    requestedView === 'metrics' || requestedView === 'history' || requestedView === 'calendar' ? requestedView :
    query.has('paymentMonth') ? 'calendar' : 'dashboard';
  const declared = mode === 'declared';
  const eventMode = mode === 'history' || declared;
  const selectedUnit = query.get('divCurrency') ?? '';
  const unit = /^[A-Z]{3}$/.test(selectedUnit) ? selectedUnit : '';
  const requestedStatus = query.get('divStatus');
  const status = requestedStatus === 'dated' || requestedStatus === 'undated' ? requestedStatus : '';
  const requestedMonth = Number(query.get('month'));
  const month = Number.isInteger(requestedMonth) && requestedMonth >= 1 && requestedMonth <= 12
    ? requestedMonth - 1 : undefined;
  const setMonth = (value?: number) => update({month: value === undefined ? undefined : String(value + 1)});
  const [keyboardFocus, setKeyboardFocus] = useState<{year: number; month: number}>();
  const focusMonth = keyboardFocus?.year === year ? keyboardFocus.month : undefined;
  function moveYear(next: number, nextMonth: number) {
    if (next < currentYear - 9 || next > currentYear) return;
    setKeyboardFocus({year: next, month: nextMonth});
    update({year: String(next), month: String(nextMonth + 1)});
  }
  const [state, setState] = useState<{year: number; data?: Calendar; error?: string}>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!eventMode) return;
    let active = true;
    const range = new URLSearchParams({start: year + '-01-01'});
    if (year < currentYear) range.set('end', year + '-12-31');
    api('portfolios/' + encodeURIComponent(account) + '/dividends?' + range).then(result => {
      if (active) setState({year, data: result});
    }).catch(error => {
      if (active) setState({year, error: error.message});
    });
    return () => { active = false; };
  }, [year, currentYear, account, eventMode, attempt]);

  const result = state?.year === year ? state.data : undefined;
  const scoped = result?.data.filter(row => (!unit || row.currency === unit) &&
    (!status || (status === 'dated') === Boolean(row.payment_date))) ?? [];
  const monthly = unit || status ? dividendMonthsForEvents(scoped) : result?.monthly;
  const incompleteMonths = new Set(scoped.filter(row => declared ? row.amount_per_share == null : row.gross_estimate == null)
    .map(row => Number(row.date.slice(5, 7)) - 1));
  const eventMonths = declared ? new Set(scoped.map(row => Number(row.date.slice(5, 7)) - 1)) : undefined;
  const visible = scoped.filter(row =>
    month === undefined || Number(row.date.slice(5, 7)) === month + 1);
  function entries(rows: Dividend[]) {
    return rows.map<DividendEntry>((row, index) => {
      const amount = declared ? row.amount_per_share : row.gross_estimate;
      return {
        key: row.instrument + row.date + index, instrument: row.instrument, amountLabel: declared ? 'Bruto declarado por ação' : 'Bruto estimado',
        amount: amount != null && row.currency ? dividendMoney(amount, row.currency, hidden) : '—',
        fields: [['Data ex-dividendo', dividendDate(row.date)], ['Data de declaração', dividendDate(row.declared_at)],
          ['Data de registo', dividendDate(row.record_date)],
          ['Data de pagamento', dividendDate(row.payment_date)],
          ['Distribuição', dividendDistributionLabel(row.distribution_type, row.period)],
          ...(!declared ? [['Quantidade elegível', hidden ? '••••' :
            new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 8}).format(Number(row.quantity))] as const] : []),
          ...(!declared && row.eligible_as_of ? [['Data de referência da posição', dividendDate(row.eligible_as_of)] as const] : []),
          ...(!declared && row.received_amount != null && row.currency ? [['Líquido recebido', dividendMoney(row.received_amount, row.currency, hidden)] as const] : []),
          ...(!declared && row.recorded_gross != null && row.currency ? [['Bruto registado', dividendMoney(row.recorded_gross, row.currency, hidden)] as const] : []),
          ...(!declared && row.gross_difference != null && row.currency ? [['Diferença no bruto', dividendMoney(row.gross_difference, row.currency, hidden)] as const] : []),
          ['Fonte', <Link href={dividendEventHref(row.instrument, account, row.date, row.event_key)}>{row.source ?? result?.source}</Link>]],
      };
    });
  }
  function changeYear(offset: number) {
    setKeyboardFocus(undefined);
    update({year: String(year + offset), month: undefined});
  }

  const viewControls = <div className="dividend-views" role="group" aria-label="Vista dos dividendos">
    {mode !== 'dashboard' && <button onClick={() => update({view: undefined, paymentMonth: undefined})}>Visão geral</button>}
    {mode !== 'dashboard' && <button aria-pressed={mode === 'calendar'} onClick={() => update({view: 'calendar', month: undefined})}>Calendário</button>}
    <button aria-pressed={mode === 'received'} onClick={() => update({view: 'received', month: undefined})}>Recebidos</button>
    <button aria-pressed={mode === 'projection'} onClick={() => update({view: 'projection', month: undefined})}>
      {mode === 'dashboard' ? 'Previsão detalhada' : 'Previsão'}</button>
    <button aria-pressed={mode === 'history'} onClick={() => update({view: 'history', month: undefined})}>Histórico estimado</button>
    <button aria-pressed={declared} onClick={() => update({view: 'declared', month: undefined})}>Declarados</button>
    <button aria-pressed={mode === 'metrics'} onClick={() => update({view: 'metrics', month: undefined})}>Métricas</button>
  </div>;
  return <>
    <PageHeading title="Dividendos" back={portfolioLink('/portfolio', account, currency)}/>
    <AccountRouteSelect account={account} route="/dividends" currency={currency}/>
    <section className="panel dividend-calendar" id="dividendos">
      {mode === 'history' && month === undefined && <DividendOverview key={account + ':' + year} account={account} year={year}
        currentYear={currentYear} hidden={hidden} showView={view => update({view, month: undefined})}/>}
      {mode === 'dashboard' && <DividendDashboard key={account} account={account} currency={currency} hidden={hidden}
        requestedPeriod={query.get('divPeriod')} selectedMonth={query.get('divMonth')} selectedUnit={unit} update={update}
        advancedViews={viewControls}/>}
      {mode !== 'dashboard' && <div className="dividend-toolbar">
      {viewControls}
      {(mode === 'received' || eventMode) && <div className="dividend-year">
        <button aria-label="Ano anterior" disabled={year <= currentYear - 9} onClick={() => changeYear(-1)}>‹</button>
        <strong>{year}</strong>
        <button aria-label="Ano seguinte" disabled={year >= currentYear} onClick={() => changeYear(1)}>›</button>
      </div>}
      </div>}
      {mode === 'calendar' && <DividendPaymentCalendar key={account} account={account} hidden={hidden}
        requestedMonth={query.get('paymentMonth')} onMonth={paymentMonth => update({paymentMonth})}/>}
      {mode === 'received' && <ReceivedDividends key={account + ':' + year} account={account} year={year} hidden={hidden}
        month={month} setMonth={setMonth} unit={unit} onFilter={update} onMoveYear={moveYear} focusMonth={focusMonth}/>}
      {mode === 'projection' && <DividendProjection key={account} account={account} hidden={hidden} unit={unit} status={status} onFilter={update}/>}
      {mode === 'metrics' && <DividendMetrics key={account} account={account} hidden={hidden}/>}
      {eventMode && <>
        <h2>{declared ? 'Dividendos declarados' : 'Histórico de dividendos'}</h2>
        <p className="muted">{declared ? 'Montantes brutos declarados por ação para eventos com posições elegíveis.' :
          'Estimativas brutas com base nas posições elegíveis na data ex-dividendo.'}</p>
        {state?.year !== year ? <p role="status">A obter dividendos…</p> : state.error ?
          <div className="error"><p role="alert">{state.error}</p>
            <button type="button" onClick={() => {setState(undefined); setAttempt(value => value + 1);}}>Tentar novamente</button>
          </div> : result && <>
          <DividendFilters currency={unit} currencies={result.data.flatMap(row => row.currency ? [row.currency] : [])}
            status={status} update={update}/>
          <DividendCoverage stale={result.stale} issues={[
            ...(result.unavailable.length ? ['Sem cobertura para ' + result.unavailable.join(', ') + '.'] : []),
            ...(incompleteMonths.size ? ['Há eventos com valor bruto indisponível.'] : []),
          ]}/>
          {result.data.length > 0 && <>
            <DividendMonths year={year} totals={declared ? undefined : monthly} eventMonths={eventMonths} month={month} onMonth={setMonth} onMoveYear={moveYear} focusMonth={focusMonth}
              incomplete={result.unavailable.length > 0} incompleteMonths={incompleteMonths} label="Calendário por data ex-dividendo"/>
            {!declared && <><DividendTotals title={'Total bruto estimado · ' + (month === undefined ? year : dividendMonthName(year, month) + ' ' + year)}
              totals={month === undefined ? annualDividendTotals(monthly) : monthly?.[dividendMonthKey(year, month)]} hidden={hidden}/>
            <DividendQuarters year={year} totals={monthly} unit={unit} hidden={hidden} onMonth={setMonth}/></>}
          </>}
          {visible?.length ? <>
            {visible.some(row => row.payment_date) && <DividendEntries title="Eventos por ativo" entries={entries(visible.filter(row => row.payment_date))}/>}
            {visible.some(row => !row.payment_date) && <DividendEntries title="Eventos sem data de pagamento na fonte"
              entries={entries(visible.filter(row => !row.payment_date))}/>}
          </> : <ViewState kind="empty" title="Sem eventos disponíveis para o período."/>}
          <p className="muted">Fonte dos eventos · {result.source}</p>
        </>}
      </>}
      {(mode === 'history' || mode === 'received') && month !== undefined && <DividendMonthComparison
        account={account} year={year} month={month} unit={unit} hidden={hidden}/>}
    </section>
  </>;
}
