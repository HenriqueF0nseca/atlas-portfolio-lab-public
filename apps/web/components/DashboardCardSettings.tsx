'use client';

import {useEffect, useState} from 'react';
import {api} from './api';

const cardNames = {positions: 'Posições', sales: 'Vendas', allocation: 'Atribuição', dividends: 'Dividendos',
  performance: 'Desempenho', transactions: 'Transações'} as const;
export type DashboardCard = keyof typeof cardNames;
const defaults = Object.keys(cardNames) as DashboardCard[];
const path = 'portfolios/preferences/dashboard';

export function useDashboardCards() {
  const [cards, setCards] = useState<DashboardCard[]>(defaults);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api(path, {signal: controller.signal}).then(value => {
      if (controller.signal.aborted) return;
      if (!Array.isArray(value.cards) || !value.cards.every((card: string) => Object.hasOwn(cardNames, card))) {
        setLoadError(true);
        return;
      }
      setCards(value.cards);
      setReady(true);
    }).catch(() => {if (!controller.signal.aborted) setLoadError(true);});
    return () => controller.abort();
  }, [attempt]);
  async function save(next: DashboardCard[]) {
    const result = await api(path, {method: 'PUT', headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({cards: next})});
    setCards(result.cards);
  }
  function retry() {
    setLoadError(false);
    setAttempt(value => value + 1);
  }
  return {cards, ready, save, loadError, retry};
}

export default function DashboardCardSettings({cards, ready, save, loadError, retry}: ReturnType<typeof useDashboardCards>) {
  const [draft, setDraft] = useState<DashboardCard[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{error: boolean; text: string}>();
  const visible = draft ?? cards;
  const omitted = defaults.filter(card => !visible.includes(card));

  function edit(next: DashboardCard[]) {
    setMessage(undefined);
    setDraft(next);
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await save(visible);
      setDraft(undefined);
      setMessage({error: false, text: 'Resumo guardado.'});
    } catch (error) {
      setMessage({error: true, text: (error as Error).message});
    } finally {
      setBusy(false);
    }
  }

  return <details className="portfolio-customize">
    <summary>Personalizar resumo</summary>
    {loadError && <div><p role="alert">Preferências do resumo indisponíveis.</p>
      <button type="button" onClick={retry}>Tentar novamente</button></div>}
    <form onSubmit={submit}>
      <fieldset disabled={!ready || busy}>
        <legend>Cartões visíveis</legend>
        {visible.length ? <ol>{visible.map((card, index) => <li key={card}>
          <span>{cardNames[card]}</span>
          <button type="button" disabled={index === 0} aria-label={'Subir ' + cardNames[card]} onClick={() => {
            const next = [...visible];
            [next[index - 1], next[index]] = [next[index], next[index - 1]];
            edit(next);
          }}>Subir</button>
          <button type="button" aria-label={'Ocultar ' + cardNames[card]}
            onClick={() => edit(visible.filter(value => value !== card))}>Ocultar</button>
        </li>)}</ol> : <p>Sem cartões visíveis.</p>}
        <div className="portfolio-customize-actions">
          {omitted.map(card => <button type="button" key={card} onClick={() => edit([...visible, card])}>
            Mostrar {cardNames[card]}
          </button>)}
          <button type="button" onClick={() => edit(defaults)}>Repor cartões</button>
          <button type="submit">{busy ? 'A guardar…' : 'Guardar resumo'}</button>
        </div>
      </fieldset>
      {message && <p role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </form>
  </details>;
}
