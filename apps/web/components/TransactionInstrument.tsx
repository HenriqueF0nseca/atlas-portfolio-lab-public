import {useEffect, useRef, useState} from 'react';
import {useInstrumentSearch, type Instrument} from './useInstrumentSearch';

export default function TransactionInstrument({selection, onSelect}: {
  selection?: Instrument; onSelect: (selection?: Instrument) => void;
}) {
  const [query, setQuery] = useState('');
  const {term, current, retry} = useInstrumentSearch(selection ? '' : query);
  const focusSearch = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const change = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!focusSearch.current) return;
    (selection ? change.current : input.current)?.focus();
    focusSearch.current = false;
  }, [selection]);

  return <div className="transaction-instrument">
    {selection ? <>
      <p><strong>{selection.name}</strong><br/>{selection.id} · {selection.exchange} · {selection.currency}
        {selection.isin && <> · ISIN {selection.isin}</>}</p>
      <button type="button" ref={change} onClick={() => {focusSearch.current = true; onSelect(undefined);}}>Alterar ativo</button>
    </> : <>
      <label>Pesquisar ativo<input ref={input} placeholder="Ticker, nome ou ISIN" maxLength={100}
        value={query} onChange={event => setQuery(event.target.value)}/></label>
      {term && (!current ? <p role="status">A pesquisar…</p> : current.error ? <>
        <p role="alert">{current.error}</p><button type="button" onClick={retry}>Tentar novamente</button>
      </> : <>
        {current.warning && <p role="status">{current.warning}</p>}
        {current.assets?.length ? <ul aria-label="Listings encontrados">{current.assets.map(item => <li key={item.id}>
          <button type="button" onClick={() => {focusSearch.current = true; onSelect(item);}}>
            <strong>{item.name}</strong><span>{item.id} · {item.exchange} · {item.currency}
              {item.isin && <> · ISIN {item.isin}</>}</span>
          </button>
        </li>)}</ul> : <p role="status">Nenhum listing encontrado.</p>}
      </>)}
    </>}
  </div>;
}
