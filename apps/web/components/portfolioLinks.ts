import {displayCurrency} from './displayCurrency';

export function portfolioLink(path: string, account: string, currency?: string) {
  const query = new URLSearchParams();
  if (account !== 'aggregated') query.set('account', account);
  const unit = displayCurrency(currency);
  if (unit && unit !== 'USD') query.set('currency', unit);
  const suffix = query.toString();
  return suffix ? path + '?' + suffix : path;
}

