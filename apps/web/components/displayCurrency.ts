export const displayCurrencies = ['USD', 'EUR', 'GBP'] as const;

export function displayCurrency(unit?: string | null) {
  return displayCurrencies.find(currency => currency === unit);
}

export function fxPairLabel(pair?: string) {
  const value = pair ?? 'EURUSD';
  return value.slice(0, 3) + '/' + value.slice(3);
}
