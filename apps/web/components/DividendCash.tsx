'use client';

import {useEffect, useRef, useState} from 'react';
import Link from 'next/link';
import {api} from './api';
import DividendMonths from './DividendMonths';
import {DividendQuarters} from './DividendCalendarTotals';
import DividendReconciliation from './DividendReconciliation';
import DividendScenario from './DividendScenario';
import DividendPaymentCorrection, {type EditablePayment} from './DividendPaymentCorrection';
import {sumDecimalAmounts} from './cashMovementTotals';
import {dividendDate, dividendDistributionLabel, dividendEventHref, dividendPaymentHref, dividendMoney, dividendMonthKey, dividendMonthName,
  DividendCoverage, DividendEntries, DividendEstimateChanges, DividendFilters, DividendIssuerNotices, DividendTotals,
  selectDividendCurrency, type DistributionType, type DividendEstimateChange, type DividendIssuerNotice} from './DividendPresentation';

type Payment = EditablePayment & {instrument_id: string; origin?: 'atlas' | 'manual' | 'import'; reconciled_ex_date?: string | null};
type Projection = {instrument: string; currency: string; quantity: string; annual_estimate: string};
type PaymentTotals = Record<string, {net: string; known_tax: string; missing_tax: number; gross: string | null}>;

export function ReceivedDividends({account, year, hidden, month, setMonth, unit, onFilter, onMoveYear, focusMonth}: {
  account: string; year: number; hidden: boolean; month?: number; setMonth: (month?: number) => void;
  unit: string; onFilter: (value: Record<string, string | undefined>) => void;
  onMoveYear?: (year: number, month: number) => void; focusMonth?: number;
}) {
  const [accounts, setAccounts] = useState<{id: string; name: string; archived_at?: string | null}[]>([]);
  const [target, setTarget] = useState(account === 'aggregated' ? '' : account);
  const [result, setResult] = useState<{data: Payment[]; monthly: Record<string, Record<string, string>>;
    totals?: Record<string, string>; amounts?: PaymentTotals; monthly_amounts?: Record<string, PaymentTotals>;
    duplicates?: {first: Payment; second: Payment}[]; duplicates_truncated?: boolean}>();
  const [error, setError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [saved, setSaved] = useState(false);
  const [corrected, setCorrected] = useState(false);
  const [reload, setReload] = useState(0);
  const saving = useRef(false);
  const submission = useRef<{payload: string; id: string} | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api('portfolios').then(rows => {if (active) setAccounts(rows);})
      .catch(error => {if (active) setSaveError(error.message);});
    return () => {active = false;};
  }, []);
  useEffect(() => {
    let active = true;
    const range = new URLSearchParams({start: year + '-01-01', include_duplicates: 'true'});
    if (year < new Date().getFullYear()) range.set('end', year + '-12-31');
    api('portfolios/' + encodeURIComponent(account) + '/dividend-payments?' + range)
      .then(data => {if (active) setResult(data);})
      .catch(error => {if (active) setError(error.message);});
    return () => {active = false;};
  }, [account, year, reload]);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!target || saving.current) return;
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    saving.current = true;
    setBusy(true);
    setSaveError('');
    setSaved(false);
    const payload = {...fields, currency: String(fields.currency).toUpperCase(),
      withheld_tax: fields.withheld_tax || null};
    const fingerprint = JSON.stringify([target, payload]);
    if (submission.current?.payload !== fingerprint) {
      submission.current = {payload: fingerprint, id: crypto.randomUUID()};
    }
    try {
      await api('portfolios/' + encodeURIComponent(target) + '/dividend-payments', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...payload, request_id: submission.current.id}),
      });
      submission.current = null;
      form.reset();
      setSaved(true);
      setError('');
      setReload(value => value + 1);
    } catch (failure) {
      setSaveError((failure as Error).message);
    } finally {
      saving.current = false;
      setBusy(false);
    }
  }
  const visible = result?.data.filter(row => (!unit || row.currency === unit) &&
    (month === undefined || row.payment_date.startsWith(dividendMonthKey(year, month)))) ?? [];
  const amounts = selectDividendCurrency(month === undefined ? result?.amounts : result?.monthly_amounts?.[dividendMonthKey(year, month)], unit);
  const monthly = result && Object.fromEntries(Object.entries(result.monthly)
    .map(([key, totals]) => [key, selectDividendCurrency(totals, unit) ?? {}]));
  const taxGaps = Object.entries(selectDividendCurrency(result?.amounts, unit) ?? {}).filter(([, totals]) => totals.missing_tax > 0);
  const duplicates = result?.duplicates?.filter(({first, second}) => (!unit || first.currency === unit) &&
    (month === undefined || [first, second].some(row => row.payment_date.startsWith(dividendMonthKey(year, month))))) ?? [];
  const exportQuery = new URLSearchParams({year: String(year), format: 'csv'});
  if (unit) exportQuery.set('currency', unit);
  return <>
    <h2>Dividendos recebidos</h2>
    <p className="muted">Pagamentos registados na carteira, agrupados pela data de pagamento.</p>
    {error ? <p className="error" role="alert">{error}</p> : !result ? <p role="status">A obter pagamentos…</p> : <>
      {result.data.length > 0 && <DividendTotals title={'Total recebido · ' + (month === undefined ? year : dividendMonthName(year, month) + ' ' + year)}
        totals={month === undefined ? selectDividendCurrency(result.totals, unit) : monthly?.[dividendMonthKey(year, month)]} hidden={hidden}/>}
      <DividendFilters currency={unit} currencies={result.data.map(row => row.currency)} update={onFilter}/>
      {result.data.length > 0 && <a download href={`/api/v1/portfolios/${encodeURIComponent(account)}/exports/dividend-payments?${exportQuery}`}>
        Exportar dividendos do ano em CSV</a>}
      {corrected && <p role="status">Correção de dividendo guardada.</p>}
      {taxGaps.length > 0 && <section aria-label="Retenção desconhecida no ano">
        <h3>Retenção desconhecida · {year}</h3>
        <ul>{taxGaps.map(([currency, totals]) => <li key={currency}>{currency} · {totals.missing_tax}{' '}
          {totals.missing_tax === 1 ? 'pagamento afetado' : 'pagamentos afetados'}</li>)}</ul>
      </section>}
      {duplicates.length > 0 && <details><summary>Possíveis duplicados ({duplicates.length})</summary>
        <p>Registos do mesmo ativo, conta e moeda com líquido igual e até sete dias de diferença.</p>
        {result.duplicates_truncated && <p>A lista apresenta até 100 pares.</p>}
        <ul>{duplicates.map(({first, second}) => <li key={first.id + ':' + second.id}>{first.instrument_id} · {first.currency}
          <ul>{[first, second].map(payment => <li key={payment.id}>
            <Link href={dividendPaymentHref(account, payment.payment_date, payment.id)}>{dividendDate(payment.payment_date)}</Link>
            {' · '}{dividendMoney(payment.received_amount, payment.currency, hidden)}
          </li>)}</ul></li>)}</ul>
      </details>}
      {result.data.length > 0 && <><DividendMonths year={year} totals={monthly} month={month} onMonth={setMonth}
        label="Calendário por data de pagamento" onMoveYear={onMoveYear} focusMonth={focusMonth}/>
      <DividendQuarters year={year} totals={monthly} unit={unit} hidden={hidden} onMonth={setMonth}/>
      </>}
      {amounts && Object.entries(amounts).map(([currency, totals]) => <section key={currency} aria-label={'Totais registados em ' + currency}>
        <h3>{currency}</h3>
        <p>Bruto registado · {totals.gross == null ? 'Incompleto' : dividendMoney(totals.gross, currency, hidden)}
          {' | '}Imposto conhecido · {dividendMoney(totals.known_tax, currency, hidden)}
          {' | '}Líquido · {dividendMoney(totals.net, currency, hidden)}</p>
        {!!totals.missing_tax && <p className="muted">Imposto em falta em {totals.missing_tax} pagamento(s).</p>}
      </section>)}
      {visible.length ? <DividendEntries title="Pagamentos por ativo" companyGrouping entries={visible.map(row => ({
        key: row.id, anchor: 'dividend-payment-' + row.id, instrument: row.instrument_id, amountLabel: 'Líquido recebido',
        amount: dividendMoney(row.received_amount, row.currency, hidden),
        fields: [['Data de pagamento', dividendDate(row.payment_date)],
          ['Data ex-dividendo', row.reconciled_ex_date ? dividendDate(row.reconciled_ex_date) : 'Sem associação confirmada'],
          ['Origem', <Link href={dividendPaymentHref(account, row.payment_date, row.id)}>
            {row.origin === 'manual' ? 'Registo manual' : row.origin === 'import' ? 'Registo importado' : 'Registo Atlas'}
          </Link>],
          ...(account === 'aggregated' ? [['Conta', accounts.find(item => item.id === row.portfolio_id)?.name ?? '—'] as const] : []),
          ['Bruto registado', row.withheld_tax == null ? 'Indisponível' : dividendMoney(sumDecimalAmounts(row.received_amount, row.withheld_tax), row.currency, hidden)],
          ['Imposto retido', row.withheld_tax == null ? 'Desconhecido' : dividendMoney(row.withheld_tax, row.currency, hidden)],
          ...(!hidden ? [['Correções', <DividendPaymentCorrection payment={row}
            onSaved={() => {setCorrected(true); setReload(value => value + 1);}}/>] as const] : [])],
      }))}/> : <p>{month === undefined ? 'Sem dividendos recebidos registados neste ano.' : 'Sem pagamentos registados neste mês.'}</p>}
    </>}
    <DividendReconciliation account={account} year={year} hidden={hidden} refresh={reload}
      onSaved={() => setReload(value => value + 1)}/>
    <details className="dividend-payment-form">
      <summary>Registar um dividendo recebido</summary>
      <form onSubmit={save}>
        {account === 'aggregated' && <label>Conta<select value={target} onChange={event => setTarget(event.target.value)} required>
          <option value="">Selecionar conta</option>
          {accounts.filter(row => !row.archived_at).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
        </select></label>}
        <label>Identificador do ativo<input name="instrument_id" placeholder="Ex.: AMD.US" required/></label>
        <label>Data de pagamento<input name="payment_date" type="date" required/></label>
        <label>Moeda do pagamento<input name="currency" pattern="[A-Za-z]{3}" maxLength={3} required/></label>
        <label>Valor recebido<input name="received_amount" type="number" inputMode="decimal" min="0.00000001" step="any" required/></label>
        <label>Imposto retido na moeda do pagamento, se conhecido<input name="withheld_tax" type="number" inputMode="decimal" min="0" step="any"/></label>
        <button disabled={busy || !target}>{busy ? 'A guardar…' : 'Guardar pagamento'}</button>
      </form>
      {saved && <p role="status">Pagamento guardado.</p>}
      {saveError && <p role="alert">{saveError}</p>}
    </details>
  </>;
}

export function DividendProjection({account, hidden, unit, status, onFilter}: {
  account: string; hidden: boolean; unit: string; status: string; onFilter: (value: Record<string, string | undefined>) => void;
}) {
  const [result, setResult] = useState<{data: Projection[]; totals?: Record<string, string>;
    unavailable: string[]; incomplete?: string[]; no_distributions?: string[];
    scheduled?: {instrument: string; ex_date: string; payment_date: string | null; amount: string | null;
      currency: string | null; quantity: string; status: 'date_announced' | 'payment_announced'; record_date?: string;
      event_key?: string; quantity_as_of?: string; period?: string | null; distribution_type?: DistributionType}[];
    calendar_unavailable?: string[]; special_events?: {instrument: string; date: string}[];
    changes?: DividendEstimateChange[];
    issuer_notices?: DividendIssuerNotice[];
    stale: boolean; period_start: string; period_end: string; forecast_from?: string; forecast_through?: string}>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api('portfolios/' + encodeURIComponent(account) + '/dividend-projection')
      .then(data => {if (active) setResult(data);})
      .catch(error => {if (active) setError(error.message);});
    return () => {active = false;};
  }, [account]);
  const events = result?.scheduled?.filter(event => (!unit || event.currency === unit) &&
    (!status || (status === 'dated') === Boolean(event.payment_date))) ?? [];
  const announced = events.filter(event => event.payment_date);
  const withoutDate = events.filter(event => !event.payment_date);
  const estimates = result?.data.filter(row => !unit || row.currency === unit) ?? [];
  const changes = result?.changes?.filter(row => !unit || row.currency === unit) ?? [];
  return <>
    <h2>Previsão anual de dividendos</h2>
    <p className="muted">Estimativa bruta anual com as posições atuais e as distribuições por ação dos últimos 365 dias, ajustadas a splits. Os eventos assinalados como extraordinários ficam fora da estimativa.</p>
    {error ? <p className="error" role="alert">{error}</p> : !result ? <p role="status">A calcular projeção…</p> : <>
      <DividendFilters currency={unit} currencies={[...result.data.map(row => row.currency),
        ...(result.changes ?? []).map(row => row.currency),
        ...(result.scheduled ?? []).flatMap(row => row.currency ? [row.currency] : [])]} status={status} update={onFilter}/>
      <DividendTotals title={result.unavailable.length || result.incomplete?.length || changes.length || result.issuer_notices?.length ?
        'Estimativa anual parcial' : 'Estimativa anual'} totals={selectDividendCurrency(result.totals, unit)} hidden={hidden}/>
      <DividendCoverage stale={result.stale} issues={[
        ...(result.unavailable.length ? ['Histórico indisponível para ' + result.unavailable.join(', ') + '.'] : []),
        ...(result.incomplete?.length ? ['Histórico incompleto para ' + result.incomplete.join(', ') + '.'] : []),
      ]}/>
      <DividendEstimateChanges changes={changes}/>
      <DividendIssuerNotices notices={result.issuer_notices ?? []}/>
      {!!result.no_distributions?.length && <p className="muted">Sem distribuições no período para {result.no_distributions.join(', ')}.</p>}
      {!!result.special_events?.length && <details><summary>Distribuições extraordinárias excluídas ({result.special_events.length})</summary>
        <ul>{result.special_events.map((event, index) => <li key={event.instrument + event.date + index}>
          {event.instrument} · {dividendDate(event.date)}</li>)}</ul>
      </details>}
      {estimates.length ? <DividendEntries title="Previsão por ativo" entries={estimates.map(row => ({
        key: row.instrument + ':' + row.currency, instrument: row.instrument, amountLabel: 'Estimativa anual',
        amount: dividendMoney(row.annual_estimate, row.currency, hidden),
        fields: [['Quantidade atual', hidden ? '••••' : Number(row.quantity).toLocaleString('pt-PT')]],
      }))}/> : <p>Sem distribuições disponíveis para projetar.</p>}
      <p className="muted">EODHD · Dados de {dividendDate(result.period_start)} a {dividendDate(result.period_end)}</p>
      <DividendScenario account={account} hidden={hidden} unit={unit}/>
      <h3>Pagamentos anunciados</h3>
      {result.forecast_from && result.forecast_through && <p className="muted">
        De {dividendDate(result.forecast_from)} a {dividendDate(result.forecast_through)}
      </p>}
      {announced.length ? <ul className="cash-months">{announced.map((event, index) => <li key={event.instrument + event.ex_date + index}>
        <h4>{event.instrument} · Pagamento anunciado</h4>
        <p>Ex-dividendo {dividendDate(event.ex_date)} · Pagamento {dividendDate(event.payment_date)} ·{' '}
          {event.amount != null && event.currency ? dividendMoney(event.amount, event.currency, hidden) : 'Dados insuficientes para estimar o pagamento'}</p>
        {event.record_date && <p>Data de registo · {dividendDate(event.record_date)}</p>}
        <p>Distribuição · {dividendDistributionLabel(event.distribution_type, event.period)}</p>
        <p className="muted">Quantidade elegível · {hidden ? '••••' : event.quantity}
          {event.quantity_as_of && <> · posição de {dividendDate(event.quantity_as_of)}</>}</p>
        <Link href={dividendEventHref(event.instrument, account, event.ex_date, event.event_key)}>Evento EODHD</Link>
      </li>)}</ul> : <p>Sem datas de pagamento anunciadas na fonte.</p>}
      {withoutDate.length > 0 && <section aria-label="Eventos sem data de pagamento">
        <h3>Eventos sem data de pagamento na fonte</h3>
        <ul className="cash-months">{withoutDate.map((event, index) => <li key={event.instrument + event.ex_date + index}>
          <h4>{event.instrument}</h4><p>Data ex-dividendo anunciada · {dividendDate(event.ex_date)}</p>
          <p>Distribuição · {dividendDistributionLabel(event.distribution_type, event.period)}</p>
          <p>Posição atual · {hidden ? '••••' : event.quantity}
            {event.quantity_as_of && <> · {dividendDate(event.quantity_as_of)}</>}</p>
          <p>Fonte · EODHD</p>
        </li>)}</ul>
      </section>}
      {!!result.calendar_unavailable?.length && <p className="muted">Calendário indisponível para {result.calendar_unavailable.join(', ')}.</p>}
    </>}
  </>;
}
