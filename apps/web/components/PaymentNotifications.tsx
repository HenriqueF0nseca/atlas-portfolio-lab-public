'use client';

import Link from 'next/link';
import {useEffect, useState} from 'react';
import {api} from './api';
import {dividendDate, dividendMoney, dividendPaymentHref} from './DividendPresentation';
import PageHeading from './PageHeading';
import DeviceNotificationSettings from './DeviceNotificationSettings';
import {notifyDevice} from './deviceNotifications';

type Notice = {payment_id: string; instrument_id: string; payment_date: string; currency: string;
  amount: string; created_at: string; read_at: string | null};
const noticeTime = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeStyle: 'short', timeZone: 'Europe/Lisbon'});

export default function PaymentNotifications() {
  const [enabled, setEnabled] = useState<boolean>();
  const [notices, setNotices] = useState<Notice[]>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const options = {signal: controller.signal};
    async function load() {
      try {
        const preference = await api('notifications/preferences', options);
        if (controller.signal.aborted) return;
        setEnabled(preference.payments);
        if (preference.payments) {
          const result = await api('notifications/refresh', {...options, method: 'POST'});
          if (!controller.signal.aborted && result.inserted > 0) void notifyDevice('dividend');
        }
        const result = await api('notifications', options);
        if (!controller.signal.aborted) setNotices(result.data);
      } catch (failure) {
        if (!controller.signal.aborted) setError((failure as Error).message);
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  async function changePreference() {
    if (pending || enabled === undefined) return;
    setPending(true);
    setError('');
    try {
      await api('notifications/preferences', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({payments: !enabled})});
      setEnabled(!enabled);
      setAttempt(value => value + 1);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  async function read(payment: string) {
    if (pending) return;
    setPending(true);
    setError('');
    try {
      await api(`notifications/${encodeURIComponent(payment)}/read`, {method: 'PUT'});
      const result = await api('notifications');
      setNotices(result.data);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(false);
    }
  }

  return <>
    <PageHeading title="Notificações" back="/portfolio"/>
    <DeviceNotificationSettings/>
    <section className="panel">
      <h2>Dividendos registados</h2>
      <p className="muted">Ao abrir esta página, o Atlas procura pagamentos com data nos últimos 90 dias e cria um aviso por pagamento registado.</p>
      <button type="button" disabled={pending || enabled === undefined} aria-pressed={enabled} onClick={changePreference}>
        {enabled ? 'Desativar avisos' : 'Ativar avisos'}</button>
      {error && <><p role="alert">{error}</p><button type="button" onClick={() => {setError(''); setAttempt(value => value + 1);}}>Tentar novamente</button></>}
      <h2>{notices?.length === 100 ? 'Últimos 100 avisos' : 'Histórico de avisos'}</h2>
      {!notices && !error ? <p role="status">A obter avisos…</p> : notices?.length ? <ul className="cash-months">{notices.map(row =>
        <li key={row.payment_id}>
          <h3>{row.instrument_id}</h3>
          <p>{dividendMoney(row.amount, row.currency, false)} · Pagamento de {dividendDate(row.payment_date)}</p>
          <p className="muted">Aviso criado em <time dateTime={row.created_at}>{noticeTime.format(Date.parse(row.created_at))}</time></p>
          <Link href={dividendPaymentHref('aggregated', row.payment_date, row.payment_id)}>Ver registo do dividendo</Link>
          {row.read_at ? <p className="muted">Lido</p> : <button type="button" disabled={pending}
            onClick={() => read(row.payment_id)}>Marcar como lido</button>}
        </li>)}</ul> : notices && <p>Sem avisos registados.</p>}
    </section>
  </>;
}
