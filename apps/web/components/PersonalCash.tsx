'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api} from './api';
import {dividendDate, dividendMoney} from './DividendPresentation';
import PageHeading from './PageHeading';
import {usePageQuery} from './usePageQuery';
import ViewState from './ViewState';

type Entry = {id: string; day: string; kind: 'income' | 'expense'; category: string; currency: string;
  amount: string; repeat_monthly: boolean; repeat_source: string | null};
type Budget = {category: string; currency: string; amount: string; spent: string; remaining: string};
type Month = {entries: Entry[]; scheduled: Entry[]; budgets: Budget[];
  totals: Record<string, {income: string; expense: string; net: string}>;
  categories: Pick<Entry, 'category' | 'currency' | 'kind' | 'amount'>[]};

const endpoint = 'personal-cash';
const money = (value: string, currency: string) => dividendMoney(value, currency, false);
const entryKind = {expense: 'Despesa', income: 'Rendimento'};
const requestJson = (method: string, values: object) => ({method, headers: {'Content-Type': 'application/json'},
  body: JSON.stringify(values)});

function CashFields() {
  return <>
    <label>Categoria<input name="category" required maxLength={60}/></label>
    <label>Moeda<input name="currency" defaultValue="EUR" required minLength={3} maxLength={3} pattern="[A-Za-z]{3}"/></label>
    <label>Montante<input name="amount" type="number" inputMode="decimal" required min="0.00000001" step="0.00000001"/></label>
  </>;
}

export default function PersonalCash() {
  const {query, update} = usePageQuery();
  const today = new Date().toISOString().slice(0, 10);
  const currentMonth = today.slice(0, 7);
  const selected = query.get('mes') ?? '';
  const month = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(selected) ? selected : currentMonth;
  const day = month + '-01';
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{day: string; data?: Month; error?: string}>();
  const mutation = useRef(false);
  const retryEntry = useRef<{key: string; id: string} | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState<{message: string; error: boolean}>();
  useEffect(() => {
    const controller = new AbortController();
    api(endpoint + '?month=' + day, {signal: controller.signal})
      .then(data => {if (!controller.signal.aborted) setState({day, data});})
      .catch(error => {if (!controller.signal.aborted) setState({day, error: error.message});});
    return () => controller.abort();
  }, [day, attempt]);

  async function write(path: string, options: RequestInit, message: string, complete?: () => void) {
    if (mutation.current) return;
    mutation.current = true;
    setPending(true);
    setNotice(undefined);
    try {
      await api(endpoint + path, options);
      complete?.();
      setNotice({message, error: false});
      setAttempt(n => n + 1);
    } catch (error) {
      setNotice({message: (error as Error).message, error: true});
    } finally {
      mutation.current = false;
      setPending(false);
    }
  }

  function values(form: HTMLFormElement) {
    const fields = new FormData(form);
    return {category: String(fields.get('category')).trim(), currency: String(fields.get('currency')).toUpperCase(),
      amount: String(fields.get('amount'))};
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (mutation.current) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    const data = {...values(form), day: fields.get('day'), kind: fields.get('kind'), repeat_monthly: fields.has('repeat_monthly')};
    const key = JSON.stringify(data);
    if (retryEntry.current?.key !== key) retryEntry.current = {key, id: crypto.randomUUID()};
    void write('/entries', requestJson('POST', {id: retryEntry.current.id, ...data}), 'Movimento registado.', () => {
      retryEntry.current = undefined;
      form.reset();
      const monthOfRecord = String(data.day).slice(0, 7);
      if (monthOfRecord !== month) update({mes: monthOfRecord});
    });
  }

  function setBudget(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    void write('/budgets', requestJson('PUT', {month: day, ...values(form)}), 'Limite guardado.', () => form.reset());
  }

  function edit(event: FormEvent<HTMLFormElement>, row: Entry) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void write('/entries/' + row.id, requestJson('PATCH', {category: fields.get('category'),
      ...(row.repeat_source ? {} : {repeat_monthly: fields.has('repeat_monthly')})}), 'Movimento atualizado.');
  }

  const current = state?.day === day ? state : undefined;
  const report = current?.data;
  return <>
    <PageHeading title="Caixa pessoal" back="/portfolio"/>
    <section className="panel">
      <form key={month} onSubmit={event => {
        event.preventDefault();
        update({mes: String(new FormData(event.currentTarget).get('month'))});
      }}>
        <label>Mês<input type="month" name="month" defaultValue={month} pattern="[0-9]{4}-(0[1-9]|1[0-2])" required/></label>
        <button>Ver mês</button>
      </form>
      <details><summary>Registar rendimento ou despesa</summary>
        <form key={month} onSubmit={add}>
          <label>Data<input name="day" type="date" defaultValue={month === currentMonth ? today : day} max={today} required/></label>
          <label>Tipo<select name="kind"><option value="expense">Despesa</option><option value="income">Rendimento</option></select></label>
          <CashFields/>
          <label><input name="repeat_monthly" type="checkbox"/> Repetir mensalmente</label>
          <button disabled={pending}>Registar movimento</button>
        </form>
      </details>
      <details><summary>Definir limite mensal de despesa</summary>
        <form onSubmit={setBudget}><CashFields/><button disabled={pending}>Guardar limite</button></form>
      </details>
      {notice && <p role={notice.error ? 'alert' : 'status'}>{notice.message}</p>}
    </section>
    {current?.error ? <ViewState kind="error" title="Caixa pessoal indisponível"><p>{current.error}</p>
      <button onClick={() => {setState(undefined); setAttempt(n => n + 1);}}>Tentar novamente</button></ViewState>
      : !report ? <ViewState kind="loading" title="A obter movimentos…"/> : <>
      <section className="panel">
        <h2>Totais registados</h2>
        {!report.entries.length ? <p>Sem movimentos registados neste mês.</p> : <>
          <ul>{Object.entries(report.totals).map(([currency, total]) => <li key={currency}>
            {currency} · Rendimentos {money(total.income, currency)} · Despesas {money(total.expense, currency)} · Líquido {money(total.net, currency)}
          </li>)}</ul>
          {report.categories.length > 0 && <table><caption>Por categoria</caption><thead><tr>
            <th>Categoria</th><th>Tipo</th><th>Montante</th></tr></thead><tbody>
            {report.categories.map(row => <tr key={JSON.stringify([row.kind, row.currency, row.category])}>
              <td>{row.category}</td><td>{entryKind[row.kind]}</td><td>{money(row.amount, row.currency)}</td>
            </tr>)}
          </tbody></table>}
          <h3>Movimentos</h3>
          <ul className="cash-months">{report.entries.map(row => <li key={row.id}>
            <p>{dividendDate(row.day)} · {entryKind[row.kind]} · {row.category} · {money(row.amount, row.currency)}</p>
            <details><summary>Editar ou anular movimento</summary>
              <form key={JSON.stringify([row.category, row.repeat_monthly])} onSubmit={event => edit(event, row)}>
                <label>Categoria<input name="category" defaultValue={row.category} required maxLength={60}/></label>
                {!row.repeat_source && <label><input name="repeat_monthly" type="checkbox" defaultChecked={row.repeat_monthly}/> Repetir mensalmente</label>}
                <button disabled={pending}>Guardar alterações</button>
              </form>
              <details><summary>Anular este movimento</summary>
                <button type="button" disabled={pending} onClick={() => void write('/entries/' + row.id, {method: 'DELETE'},
                  'Movimento anulado.')}>Confirmar anulação</button>
              </details>
            </details>
          </li>)}</ul>
        </>}
      </section>
      <section className="panel"><h2>Limites de despesa</h2>
        {report.budgets.length ? <ul className="cash-months">{report.budgets.map(budget => <li key={JSON.stringify([budget.currency, budget.category])}>
          <h3>{budget.category} · {budget.currency}</h3>
          <p>Limite {money(budget.amount, budget.currency)} · Gasto {money(budget.spent, budget.currency)}</p>
          <p>{Number(budget.remaining) < 0 ? 'Em excesso ' + money(budget.remaining.slice(1), budget.currency)
            : 'Disponível ' + money(budget.remaining, budget.currency)}</p>
          <button type="button" disabled={pending} aria-label={'Remover limite de ' + budget.category + ' em ' + budget.currency}
            onClick={() => void write('/budgets?' + new URLSearchParams({month: day, category: budget.category, currency: budget.currency}),
              {method: 'DELETE'}, 'Limite removido.')}>Remover limite</button>
        </li>)}</ul> : <p>Sem limites neste mês.</p>}
      </section>
      <section className="panel"><h2>Recorrências por registar</h2>
        <p>As previsões entram nos totais quando registas a ocorrência.</p>
        {report.scheduled.length ? <ul className="cash-months">{report.scheduled.map(row => <li key={row.id}>
          <p>{dividendDate(row.day)} · {entryKind[row.kind]} · {row.category} · {money(row.amount, row.currency)}</p>
          {row.day > today ? <p>Disponível na data prevista.</p> : <button type="button" disabled={pending}
            onClick={() => void write('/recurrences/' + row.id + '/' + day, {method: 'PUT'}, 'Ocorrência registada.')}>Registar ocorrência</button>}
        </li>)}</ul> : <p>Sem recorrências por registar neste mês.</p>}
      </section>
    </>}
  </>;
}
