'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import {api} from './api';
import BenchmarkChart, {type BenchmarkSeries} from './BenchmarkChart';
import type {ChartDateSelection} from './chartPresentation';

type Instrument = {id: string; name: string; currency: string};
type Prices = {data: {date: string; value: string}[]; stale?: boolean; warning?: string;
  source: string; origin_currency: string; currency: string; missing_fx?: string[]};
type PriceResult = {instrument: Instrument; prices?: Prices; error?: string};
const popular = ['SPY', 'QQQ', 'NVDA', 'MSFT', 'AAPL', 'BTC'];
const maxReferences = 2;

export default function PortfolioReference({start, end, currency, portfolio, onComparisonChange, onReferencesChange, selection}: {
  start?: string; end?: string; currency: string; portfolio?: BenchmarkSeries;
  onComparisonChange: (active: boolean) => void;
  onReferencesChange?: (ids: string[]) => void;
  selection?: ChartDateSelection;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState<{query: string; results?: Instrument[]; error?: string}>();
  const [draft, setDraft] = useState<Instrument[]>([]);
  const [references, setReferences] = useState<Instrument[]>([]);
  const [comparison, setComparison] = useState<{key: string; results: PriceResult[]}>();
  const term = query.trim();
  const priceKey = [start, end, currency, ...references.map(item => item.id)].join(':');
  const results = comparison?.key === priceKey ? comparison.results : undefined;

  useEffect(() => {
    if (!term) return;
    let active = true;
    const timer = setTimeout(() => {
      api('instruments/search?q=' + encodeURIComponent(term)).then(result => {
        if (active) setSearch({query: term, results: result.data});
      }).catch(error => {
        if (active) setSearch({query: term, error: error.message});
      });
    }, 350);
    return () => { active = false; clearTimeout(timer); };
  }, [term]);

  useEffect(() => {
    if (!references.length || !start || !end) return;
    let active = true;
    const range = new URLSearchParams({start, end, currency});
    Promise.all(references.map(async instrument => {
      try {
        const prices = await api('instruments/' + encodeURIComponent(instrument.id) + '/benchmark?' + range);
        return {instrument, prices};
      } catch (error) {
        return {instrument, error: (error as Error).message};
      }
    })).then(results => { if (active) setComparison({key: priceKey, results}); });
    return () => { active = false; };
  }, [references, start, end, currency, priceKey]);

  const series = useMemo(() => {
    const available: BenchmarkSeries[] = portfolio ? [portfolio] : [];
    for (const {instrument, prices} of results ?? []) {
      if (prices?.data.length && !prices.stale) available.push({
        label: instrument.id + ' (' + currency + ')',
        rows: prices.data.map(row => ({date: row.date, value: Number(row.value)})),
        method: prices.origin_currency === currency ? 'Fecho diário ajustado' :
          'Fecho diário ajustado, convertido de ' + prices.origin_currency + ' com a taxa da mesma data',
        dividends: 'Ajustes de dividendos e splits do fornecedor',
        source: prices.source,
      });
    }
    return available;
  }, [currency, portfolio, results]);

  function toggle(item: Instrument) {
    setDraft(previous => previous.some(reference => reference.id === item.id)
      ? previous.filter(reference => reference.id !== item.id)
      : previous.length < maxReferences ? [...previous, item] : previous);
  }

  return <div className="portfolio-reference">
    <button onClick={() => {setDraft(references); setQuery(''); dialog.current?.showModal();}}>
      {references.length ? 'Referências (' + references.length + ') ▾' : '＋ Adicionar referência'}
    </button>
    <dialog ref={dialog} className="portfolio-reference-dialog" aria-labelledby="reference-title">
      <div className="portfolio-section-heading">
        <h2 id="reference-title">Comparar</h2>
        <button onClick={() => dialog.current?.close()} aria-label="Fechar">×</button>
      </div>
      <input aria-label="Pesquisar referência" placeholder="Pesquisar por nome ou ticker" value={query}
        onChange={event => setQuery(event.target.value)}/>
      {!term ? <><p className="muted">Popular</p><div className="portfolio-controls">
        {popular.map(ticker => <button key={ticker} onClick={() => setQuery(ticker)}>{ticker}</button>)}
      </div></> : search?.query !== term ? <p role="status">A pesquisar…</p> : search.error ?
        <p role="alert">{search.error}</p> : <ul>{search.results?.length ? search.results.map(item => {
          const selected = draft.some(reference => reference.id === item.id);
          return <li key={item.id}><label>
            <input type="checkbox" checked={selected} disabled={!selected && draft.length >= maxReferences}
              onChange={() => toggle(item)}/>{item.name} · {item.id}
          </label></li>;
        }) : <li>Sem resultados.</li>}</ul>}
      <div className="portfolio-reference-selection">
        <p className="muted">Referências selecionadas {draft.length} / {maxReferences}</p>
        <span>Carteira</span>
        {draft.map(item => <button key={item.id} aria-label={'Remover ' + item.id} onClick={() => toggle(item)}>{item.id} ×</button>)}
        <button className="portfolio-action" onClick={() => {
          setReferences(draft);
          onComparisonChange(draft.length > 0);
          onReferencesChange?.(draft.map(item => item.id));
          dialog.current?.close();
        }}>
          {draft.length ? 'Comparar' : 'Limpar referências'}
        </button>
      </div>
    </dialog>
    {references.length > 0 && <div className="portfolio-reference-result">
      {!portfolio || !start || !end ? <p>Sem rentabilidade da carteira para alinhar as referências.</p> : !results ?
        <p role="status">A obter observações…</p> : <>
          {series.length > 1 && <BenchmarkChart series={series} selection={selection}/>}
          {results.map(({instrument, prices, error}) => {
            const missingDates = prices?.missing_fx?.length ?? 0;
            const notes = [error, !prices?.data.length && !error ? 'Sem observações neste período.' : '',
              prices?.stale ? 'Excluída da comparação por dados em cache desatualizados.' : '', prices?.warning,
              missingDates ? (missingDates === 1 ? '1 data' : missingDates + ' datas') + ' sem câmbio correspondente.' : ''].filter(Boolean);
            return notes.length ? <p key={instrument.id} role={error ? 'alert' : undefined}>
              {instrument.id} · {notes.join(' ')}</p> : null;
          })}
        </>}
    </div>}
  </div>;
}
