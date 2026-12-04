import {useEffect, useState} from 'react';
import {api} from './api';
import type {Quote} from './LiveQuote';

export type QuoteObservation = {quote?: Quote; failed?: boolean};
const defaultRefreshSeconds = 60;
const simultaneousRequests = 4;

export function useInstrumentQuotes(ids: string[]) {
  const key = JSON.stringify([...new Set(ids)].sort());
  const [state, setState] = useState<{key: string; observations: Record<string, QuoteObservation>}>();

  useEffect(() => {
    const symbols: string[] = JSON.parse(key);
    if (!symbols.length) return;
    const controller = new AbortController();
    const nextCheck = new Map(symbols.map(symbol => [symbol, 0]));
    let timer: number | undefined;
    let running = false;

    async function check(symbol: string) {
      let delay = defaultRefreshSeconds;
      let observation: QuoteObservation;
      try {
        const quote: Quote = await api(`instruments/${encodeURIComponent(symbol)}/quote`, {signal: controller.signal});
        delay = Math.max(defaultRefreshSeconds, quote.refresh_after_seconds ?? defaultRefreshSeconds);
        observation = quote.data?.[0] ? {quote} : {failed: true};
      } catch {
        observation = {failed: true};
      }
      if (controller.signal.aborted) return;
      nextCheck.set(symbol, Date.now() + delay * 1000);
      setState(previous => {
        const observations = previous?.key === key ? previous.observations : {};
        const lastQuote = observations[symbol]?.quote;
        return {key, observations: {...observations, [symbol]: {...observation, quote: observation.quote ?? lastQuote}}};
      });
    }

    async function refresh() {
      if (document.hidden || running) return;
      clearTimeout(timer);
      running = true;
      const due = symbols.filter(symbol => nextCheck.get(symbol)! <= Date.now());
      for (let index = 0; index < due.length && !controller.signal.aborted && !document.hidden; index += simultaneousRequests) {
        await Promise.all(due.slice(index, index + simultaneousRequests).map(check));
      }
      running = false;
      if (!controller.signal.aborted && !document.hidden) {
        const wait = Math.max(0, Math.min(...nextCheck.values()) - Date.now());
        timer = window.setTimeout(refresh, wait);
      }
    }

    void refresh();
    document.addEventListener('visibilitychange', refresh);
    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [key]);

  return state?.key === key ? state.observations : {};
}
