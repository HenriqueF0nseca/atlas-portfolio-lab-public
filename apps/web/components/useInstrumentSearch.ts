import {useEffect, useState} from 'react';
import {api} from './api';

export type Instrument = {
  id: string; name: string; exchange: string; currency: string;
  isin?: string | null; instrument_type?: string | null; primary_listing?: boolean | null;
  market_session?: {status: string; timezone?: string; opens_at?: string; closes_at?: string; previous_close?: string};
};
type SearchResult = {query: string; assets?: Instrument[]; error?: string; warning?: string};

export function useInstrumentSearch(query: string) {
  const term = query.trim();
  const [response, setResponse] = useState<SearchResult>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!term) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api('instruments/search?q=' + encodeURIComponent(term), {signal: controller.signal}).then(result => {
        if (!controller.signal.aborted) setResponse({query: term, assets: result.data,
          warning: result.stale ? result.warning ?? 'Dados em cache desatualizados.' : undefined});
      }).catch(error => {
        if (!controller.signal.aborted) setResponse({query: term, error: error.message});
      });
    }, 350);
    return () => {controller.abort(); window.clearTimeout(timer);};
  }, [term, attempt]);

  return {
    term,
    current: response?.query === term ? response : undefined,
    retry: () => {setResponse(undefined); setAttempt(value => value + 1);},
  };
}
