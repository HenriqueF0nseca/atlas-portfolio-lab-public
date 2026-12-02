import {Asset} from '../../../components/Lab';
import {displayCurrency} from '../../../components/displayCurrency';
export default async function Page({params, searchParams}: {
  params: Promise<{id: string}>;
  searchParams: Promise<{account?: string; currency?: string; view?: string}>;
}) {
  const [{id}, query] = await Promise.all([params, searchParams]);
  const account = typeof query.account === 'string' ? query.account : undefined;
  const currency = query.currency === 'USD' ? undefined : displayCurrency(query.currency);
  return <Asset key={id} id={decodeURIComponent(id)} account={account} currency={currency} initialView={query.view}/>;
}
