"""Optional alternate minute feed for US listings and EUR/USD."""
import asyncio
import os
from datetime import datetime, timezone
from decimal import Decimal
from time import monotonic

import httpx

from .provider import ProviderError, ProviderQuotaError, cooldown_seconds
from .telemetry import ProviderRequestGate


class TwelveData:
    source = 'Twelve Data'

    def __init__(self, token=None, transport=None):
        self.token = os.getenv('TWELVEDATA_API_KEY', '') if token is None else token
        self.transport = transport
        self.cooldown_until = 0.0
        self.request_gate = ProviderRequestGate()

    def supports(self, symbol):
        return bool(self.token and (symbol.endswith('.US') or symbol == 'EURUSD.FOREX'))

    async def intraday(self, symbol, start, end):
        if not self.supports(symbol):
            raise ProviderError('Twelve Data indisponível para este listing.')
        if monotonic() < self.cooldown_until:
            raise ProviderQuotaError('A Twelve Data limitou os pedidos. A atualização será retomada após a pausa.')
        forex = symbol == 'EURUSD.FOREX'
        ticker = 'EUR/USD' if forex else symbol.removesuffix('.US')
        start_date, end_date = (datetime.fromtimestamp(value, timezone.utc) for value in (start, end))
        params = {'symbol': ticker, 'interval': '1min', 'timezone': 'UTC', 'adjust': 'none',
                  'start_date': start_date.strftime('%Y-%m-%dT%H:%M:%S'),
                  'end_date': end_date.strftime('%Y-%m-%dT%H:%M:%S'), 'outputsize': 5000}
        if not forex:
            params['country'] = 'United States'
        async with httpx.AsyncClient(timeout=10, transport=self.transport) as client:
            try:
                for attempt in range(2):
                    response = await self.request_gate.get(client, self.source, 'intraday',
                        'https://api.twelvedata.com/time_series', params=params, headers={'Authorization': 'apikey ' + self.token})
                    if response.status_code == 429:
                        self.cooldown_until = monotonic() + cooldown_seconds(response)
                        raise ProviderQuotaError('A Twelve Data limitou os pedidos. A atualização será retomada após a pausa.')
                    if response.status_code >= 500 and attempt == 0:
                        await asyncio.sleep(.25)
                        continue
                    response.raise_for_status()
                    break
                payload = response.json(parse_float=str)
                meta = payload['meta']
                if meta['symbol'].upper() != ticker.upper() or (not forex and meta['currency'] != 'USD'):
                    raise ValueError()
                values = []
                for row in payload['values']:
                    stamp = datetime.fromisoformat(row['datetime']).replace(tzinfo=timezone.utc)
                    price = Decimal(row['close'])
                    if not price.is_finite() or price <= 0:
                        raise ValueError()
                    if start_date <= stamp <= end_date:
                        values.append({'date': stamp.isoformat(), 'close': str(price)})
                if len({row['date'] for row in values}) != len(values):
                    raise ValueError()
                return sorted(values, key=lambda row: row['date'])
            except (httpx.HTTPError, KeyError, TypeError, ValueError, ArithmeticError, AttributeError):
                raise ProviderError('Histórico de um minuto indisponível na Twelve Data.') from None
