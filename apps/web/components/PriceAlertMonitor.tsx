'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {chartDate} from './chartPresentation';
import {dividendMoney} from './DividendPresentation';
import {notifyDevice} from './deviceNotifications';

type Rule = {direction: 'above' | 'below'; threshold: string; currency: string; met: boolean | null};
type Observation = {price: string; as_of: string};
type Check = {symbol: string; status: string; alerts: Rule[]; observation: Observation | null};
type Hit = {key: string; symbol: string; rule: Rule; observation: Observation; lastClose: boolean};
const refreshInterval = 120_000;

export default function PriceAlertMonitor() {
  const [active, setActive] = useState(false);
  const [status, setStatus] = useState('');
  const [hits, setHits] = useState<Hit[]>([]);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const previous = new Map<string, boolean>();
    let timer: ReturnType<typeof setTimeout>;
    let cursor: string | null = null;
    async function check() {
      try {
        const path = 'price-alerts/monitor' + (cursor ? '?' + new URLSearchParams({after: cursor}) : '');
        const report: {data: Check[]; next_after: string | null} = await api(path, {signal: controller.signal});
        if (controller.signal.aborted) return;
        const added: Hit[] = [];
        for (const {symbol, status, alerts, observation} of report.data) {
          if (!observation || !['available', 'last_close'].includes(status)) continue;
          for (const rule of alerts) {
            if (rule.met === null) continue;
            const key = [symbol, rule.direction, rule.currency, rule.threshold].join(':');
            if (rule.met && previous.get(key) !== true) {
              added.push({key: key + ':' + observation.as_of, symbol, rule, observation, lastClose: status === 'last_close'});
            }
            previous.set(key, rule.met);
          }
        }
        if (added.length) {
          void notifyDevice('price');
          setHits(current => {
            const known = new Set(current.map(hit => hit.key));
            return [...added.filter(hit => !known.has(hit.key)), ...current].slice(0, 20);
          });
        }
        if (!report.data.length && !cursor) setStatus('Sem limites de preço guardados.');
        else if (report.data.length && report.data.every(item => !['available', 'last_close'].includes(item.status))) {
          setStatus('Sem cotações utilizáveis no último grupo verificado.');
        } else setStatus('Monitorização ativa.');
        cursor = report.next_after;
      } catch {
        if (!controller.signal.aborted) setStatus('Não foi possível verificar os limites. O Atlas voltará a tentar.');
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void check(), refreshInterval);
      }
    }
    void check();
    return () => {controller.abort(); clearTimeout(timer);};
  }, [active]);

  return <section className="panel" aria-label="Monitorização dos limites de preço">
    <h2>Monitorização dos limites de preço</h2>
    <p>O Atlas verifica os limites por grupos, a cada dois minutos, enquanto manténs a Watchlist aberta.</p>
    <button type="button" onClick={() => {
      if (!active) {setHits([]); setStatus('A verificar os limites…');}
      else setStatus('Monitorização parada.');
      setActive(!active);
    }}>{active ? 'Parar monitorização' : 'Iniciar monitorização'}</button>
    {status && <p role="status">{status}</p>}
    <div aria-live="polite">
      {hits.length > 0 && <ul aria-label="Limites atingidos nesta monitorização">
        {hits.map(hit => <li key={hit.key}>
          <Link href={'/instruments/' + encodeURIComponent(hit.symbol)}>{hit.symbol}</Link>
          {' · '}{hit.rule.direction === 'above' ? 'Limite superior atingido' : 'Limite inferior atingido'}
          {' · '}{dividendMoney(hit.observation.price, hit.rule.currency, false)}
          {' · '}{chartDate(Date.parse(hit.observation.as_of), true, true)}
          {hit.lastClose && ' · Último fecho'}
        </li>)}
      </ul>}
    </div>
  </section>;
}
