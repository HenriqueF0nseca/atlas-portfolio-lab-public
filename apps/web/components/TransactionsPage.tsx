'use client';

import {useEffect, useRef, useState} from 'react';
import Link from 'next/link';
import PageHeading from './PageHeading';
import {api, ApiError} from './api';
import PortfolioImport from './PortfolioImport';
import ImportHistory from './ImportHistory';
import RealizedSales from './RealizedSales';
import PortfolioLedger from './PortfolioLedger';
import {portfolioLink} from './portfolioLinks';
import AccountSelect from './AccountSelect';
import {usePageQuery} from './usePageQuery';
import TransactionInstrument from './TransactionInstrument';
import type {Instrument} from './useInstrumentSearch';
import {tradeGross} from './cashMovementTotals';
import {chartAmount, formatQuantity} from './chartPresentation';
import {usePortfolioPrivacy} from './PortfolioPrivacy';

const validationMessages: Record<string, string> = {
  date: 'Indica uma data válida que já tenha ocorrido.',
  execution_time: 'Indica uma hora válida.',
  day_order: 'Indica um número inteiro entre 1 e 1 000 000.',
  quantity: 'Indica uma quantidade positiva com até oito casas decimais.',
  price: 'Indica um preço positivo com até oito casas decimais.',
  fees: 'Indica comissões iguais ou superiores a zero, com até oito casas decimais.',
};

function previewTotal(quantity: string, price: string) {
  if (!(Number(quantity) > 0 && Number(price) > 0)) return undefined;
  try {
    return tradeGross(quantity.replace(/^\./, '0.'), price.replace(/^\./, '0.'));
  } catch {
    return undefined;
  }
}

export default function TransactionsPage({account: initialAccount = 'aggregated', instrument, currency}: {
  account?: string; instrument?: string; currency?: string; quoteCurrency?: string;
}) {
  const {hidden} = usePortfolioPrivacy();
  const {query, update} = usePageQuery();
  const account = query.get('account') || initialAccount;
  const exportDates = new URLSearchParams();
  const from = query.get('from');
  const to = query.get('to');
  if (from) exportDates.set('start', from);
  if (to) exportDates.set('end', to);
  const exports = [
    ['transactions', 'json', 'Transações (JSON)'],
    ['transactions', 'csv', 'Transações (CSV)'],
    ['dividend-payments', 'json', 'Dividendos recebidos'],
    ['cash-entries', 'json', 'Movimentos de caixa'],
  ];
  function exportHref(kind: string, format: string) {
    const filters = new URLSearchParams(exportDates);
    if (kind === 'transactions') {
      const side = query.get('side');
      const ticker = query.get('q')?.trim();
      if (side === 'SELL' || side === 'BUY') filters.set('side', side);
      if (ticker) filters.set('q', ticker);
    }
    if (format === 'csv') filters.set('format', format);
    return '/api/v1/portfolios/' + encodeURIComponent(account) + '/exports/' + kind + (filters.size ? '?' + filters : '');
  }
  const setAccount = (value: string) => update({account: value});
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>();
  const [accountError, setAccountError] = useState('');
  const [submission, setSubmission] = useState<{account: string; message: string; error?: boolean}>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [listing, setListing] = useState<Instrument>();
  const [listingError, setListingError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState({quantity: '', price: '', fees: '0', feeCurrency: ''});
  const pending = useRef(false);
  const receipt = useRef<{fingerprint: string; id: string} | undefined>(undefined);
  const dialog = useRef<HTMLDialogElement>(null);
  const addButton = useRef<HTMLAnchorElement>(null);
  const tradeForm = useRef<HTMLFormElement>(null);

  useEffect(() => {
    function openFromLink() {
      if (window.location.hash === '#registar' && dialog.current && !dialog.current.open) dialog.current.showModal();
    }
    openFromLink();
    window.addEventListener('hashchange', openFromLink);
    return () => window.removeEventListener('hashchange', openFromLink);
  }, []);

  useEffect(() => {
    if (!instrument) return;
    const controller = new AbortController();
    api('instruments/' + encodeURIComponent(instrument), {signal: controller.signal})
      .then(result => {if (!controller.signal.aborted) setListing(previous => previous ?? result);})
      .catch(error => {if (!controller.signal.aborted) setListingError(error.message);});
    return () => controller.abort();
  }, [instrument]);

  useEffect(() => {
    let active = true;
    api('portfolios').then(rows => {if (active) setAccounts(rows);})
      .catch(error => {if (active) setAccountError(error.message);});
    return () => {active = false;};
  }, []);

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current || account === 'aggregated' || !listing) return;
    pending.current = true;
    setBusy(true);
    setSubmission(undefined);
    const form = event.currentTarget;
    try {
      const fields = Object.fromEntries(new FormData(form));
      fields.instrument_id = listing.id;
      fields.currency = listing.currency;
      if (!fields.fee_currency) delete fields.fee_currency;
      if (!fields.day_order) delete fields.day_order;
      if (fields.execution_time) {
        const local = String(fields.date) + 'T' + String(fields.execution_time);
        const offset = -new Date(local).getTimezoneOffset();
        const suffix = (offset < 0 ? '-' : '+') + String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0') + ':' + String(Math.abs(offset) % 60).padStart(2, '0');
        fields.executed_at = local + suffix;
      }
      delete fields.execution_time;
      const fingerprint = JSON.stringify([account, fields]);
      if (receipt.current?.fingerprint !== fingerprint) {
        receipt.current = {fingerprint, id: crypto.randomUUID()};
      }
      await api('portfolios/' + encodeURIComponent(account) + '/transactions', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...fields, request_id: receipt.current.id}),
      });
      receipt.current = undefined;
      form.reset();
      setPreview({quantity: '', price: '', fees: '0', feeCurrency: ''});
      setSubmission({account, message: 'Transação guardada.'});
      setRefresh(value => value + 1);
    } catch (error) {
      if (error instanceof ApiError) {
        const fieldMessages = Object.fromEntries(error.validation.flatMap(({loc}) => {
          const field = String(loc.at(-1));
          return validationMessages[field] ? [[field, validationMessages[field]]] : [];
        }));
        if (Object.keys(fieldMessages).length) setFieldErrors(fieldMessages);
      }
      setSubmission({account, message: (error as Error).message, error: true});
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const gross = previewTotal(preview.quantity, preview.price);
  const accountName = accounts?.find(item => item.id === account)?.name ?? 'Conta selecionada';
  const inputError = (name: string) => fieldErrors[name] ? {
    'aria-invalid': true, 'aria-describedby': 'trade-error-' + name,
  } : {};
  const errorText = (name: string) => fieldErrors[name] &&
    <span className="transaction-field-error" id={'trade-error-' + name}>{fieldErrors[name]}</span>;

  return <div className="transactions-page">
    <PageHeading title="Transações" back={portfolioLink('/portfolio', account, currency)}>
      <div className="market-actions">
        <Link className="button" href={portfolioLink('/dividends', account, currency)}>Dividendos da conta</Link>
        <Link className="button" href={portfolioLink('/movements', account, currency)}>Movimentos de caixa</Link>
        <a ref={addButton} className="button investment-primary" href="#registar" onClick={event => {
          if (!dialog.current) return;
          event.preventDefault();
          dialog.current.showModal();
        }}>Adicionar transação</a>
      </div>
    </PageHeading>
    <AccountSelect className="ledger-account-picker" value={account} accounts={accounts} disabled={busy} onChange={value => {
        setAccount(value);
        setSubmission(undefined);
    }}/>
    {accountError && <p role="alert">{accountError}</p>}
    <PortfolioLedger key={account} account={account} currency={currency} hidden={hidden} refresh={refresh} full
      onLedgerChange={() => setRefresh(value => value + 1)}/>
    {!hidden && <RealizedSales account={account} accounts={accounts} start={from} end={to} refresh={refresh}
      initialOpen={query.get('vendas') === '1'} ticker={query.get('q')}/>}
    <details className="panel portfolio-export">
      <summary>Exportar dados da conta</summary>
      <p>{from || to ? `Datas selecionadas · ${from || 'início'} a ${to || 'fim'}` : 'Todas as datas'}.
        O ficheiro conserva valores e moedas originais.</p>
      {from && to && from > to ? <p role="alert">Corrige o intervalo de datas antes de exportar.</p> :
        <ul>{exports.map(([kind, format, label]) => <li key={kind + format}>
          <a download href={exportHref(kind, format)}>{label}</a>
        </li>)}</ul>}
    </details>
    <dialog ref={dialog} id="registar" className="transaction-entry" aria-labelledby="transaction-entry-title" onClose={() => {
      if (window.location.hash === '#registar') window.history.replaceState(null, '', window.location.pathname + window.location.search);
      addButton.current?.focus();
    }}>
      <div className="transaction-entry-heading"><h2 id="transaction-entry-title">Registo manual</h2>
        <button aria-label="Fechar registo manual" onClick={() => dialog.current?.close()}>×</button></div>
      {Object.values(fieldErrors).some(Boolean) && <ul className="transaction-errors" aria-label="Campos a corrigir">
        {Object.entries(fieldErrors).filter(([, message]) => message).map(([name, message]) => <li key={name}>
          <a href={'#trade-input-' + name} onClick={event => {
            event.preventDefault();
            tradeForm.current?.querySelector<HTMLElement>('#trade-input-' + name)?.focus();
          }}>{message}</a>
        </li>)}
      </ul>}
      {account === 'aggregated' && <p>Escolhe uma conta para guardar a operação.</p>}
      <form ref={tradeForm} onSubmit={save} onInvalid={event => {
        const field = event.target;
        if (field instanceof HTMLInputElement && validationMessages[field.name]) {
          setFieldErrors(previous => ({...previous, [field.name]: validationMessages[field.name]}));
        }
      }} onChange={event => {
        const fields = new FormData(event.currentTarget);
        setPreview({quantity: String(fields.get('quantity') ?? ''), price: String(fields.get('price') ?? ''),
          fees: String(fields.get('fees') ?? ''), feeCurrency: String(fields.get('fee_currency') ?? '')});
        const field = event.target;
        if (field instanceof HTMLInputElement && field.validity.valid && fieldErrors[field.name]) {
          setFieldErrors(previous => ({...previous, [field.name]: ''}));
        }
      }}>
        <AccountSelect label="Conta para registar" allowAggregate={false} value={account} accounts={accounts} disabled={busy} onChange={value => {
          setAccount(value);
          setSubmission(undefined);
        }}/>
        <TransactionInstrument selection={listing} onSelect={value => {setListing(value); setListingError('');}}/>
        {listingError && <p role="alert">{listingError}</p>}
        <label>Data<input id="trade-input-date" type="date" name="date" max={new Date().toISOString().slice(0, 10)} required {...inputError('date')}/>{errorText('date')}</label>
        <label>Hora local de execução (opcional)<input id="trade-input-execution_time" type="time" name="execution_time" step="1" {...inputError('execution_time')}/>{errorText('execution_time')}</label>
        <label>Ordem no dia (opcional)<input id="trade-input-day_order" type="number" inputMode="numeric" name="day_order" min="1" max="1000000" {...inputError('day_order')}/>{errorText('day_order')}</label>
        <label>Operação<select name="side"><option value="BUY">Compra</option><option value="SELL">Venda</option></select></label>
        <label>Quantidade<input id="trade-input-quantity" name="quantity" type="number" inputMode="decimal" min="0.00000001" step="0.00000001" required {...inputError('quantity')}/>{errorText('quantity')}</label>
        <label>Preço unitário<input id="trade-input-price" name="price" type="number" inputMode="decimal" min="0.00000001" step="0.00000001" required {...inputError('price')}/>{errorText('price')}</label>
        <label>Comissões<input id="trade-input-fees" name="fees" type="number" inputMode="decimal" min="0" step="0.00000001" defaultValue="0" required {...inputError('fees')}/>{errorText('fees')}</label>
        <label>Moeda da comissão<select name="fee_currency">
          <option value="">Moeda do ativo</option><option>USD</option><option>EUR</option>
        </select></label>
        {listing && <dl className="transaction-preview" aria-label="Resumo da operação">
          <div><dt>Conta</dt><dd>{account === 'aggregated' ? 'Selecionar conta' : accountName}</dd></div>
          <div><dt>Ativo</dt><dd>{listing.id} · {listing.currency}</dd></div>
          <div><dt>Quantidade</dt><dd>{gross === undefined ? '—' : formatQuantity(preview.quantity)}</dd></div>
          <div><dt>Total bruto</dt><dd>{gross === undefined ? '—' : chartAmount(gross, listing.currency)}</dd></div>
          <div><dt>Comissões</dt><dd>{preview.fees && Number(preview.fees) >= 0 ? chartAmount(preview.fees, preview.feeCurrency || listing.currency) : '—'}</dd></div>
        </dl>}
        <button disabled={busy || account === 'aggregated' || !listing}>{busy ? 'A guardar…' : 'Guardar transação'}</button>
        <button type="button" disabled={busy} onClick={() => {
          tradeForm.current?.reset();
          receipt.current = undefined;
          setListing(undefined);
          setListingError('');
          setFieldErrors({});
          setPreview({quantity: '', price: '', fees: '0', feeCurrency: ''});
          setSubmission(undefined);
        }}>Limpar rascunho</button>
      </form>
      {submission?.account === account && <p role={submission.error ? 'alert' : 'status'}>{submission.message}</p>}
    </dialog>
    <PortfolioImport accounts={accounts} onImported={id => {if (id === account || account === 'aggregated') setRefresh(value => value + 1);}}/>
    <ImportHistory account={account} accounts={accounts} refresh={refresh} onReversed={() => setRefresh(value => value + 1)}/>
  </div>;
}
