'use client';

import {useEffect, useState} from 'react';
import {useRouter} from 'next/navigation';
import {api} from './api';
import AccountSelect from './AccountSelect';

export default function AccountRouteSelect({account, route, currency}: {
  account: string; route: '/analysis' | '/deep-dive' | '/dividends' | '/movements'; currency?: string;
}) {
  const router = useRouter();
  const [accounts, setAccounts] = useState<{id: string; name: string}[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api('portfolios').then(rows => {if (active) setAccounts(rows);})
      .catch(error => {if (active) setError(error.message);});
    return () => {active = false;};
  }, []);
  return <div className="ledger-account-picker">
    <AccountSelect value={account} accounts={accounts} disabled={!accounts} onChange={value => {
        const query = new URLSearchParams(window.location.search);
        query.set('account', value);
        if (currency) query.set('currency', currency);
        router.push(route + '?' + query);
    }}/>
    {error && <p className="muted" role="status">{error}</p>}
  </div>;
}
