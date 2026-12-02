"""Dated ECB reference rates, expressed as units per euro."""
import asyncio
from csv import DictReader
from datetime import date
from decimal import Decimal, InvalidOperation
from io import StringIO

import httpx

from .provider import ProviderDataError, ProviderError
from .telemetry import ProviderRequestGate

SOURCE = 'BCE · taxas de referência'
REFERENCE_UNITS = frozenset({'USD', 'GBP'})
request_gate = ProviderRequestGate()


async def reference_rates(unit, start, end, *, transport=None):
    if unit not in REFERENCE_UNITS:
        raise ProviderDataError('Moeda fora da cobertura de referência do BCE.')
    url = f'https://data-api.ecb.europa.eu/service/data/EXR/D.{unit}.EUR.SP00.A'
    try:
        async with httpx.AsyncClient(timeout=12, transport=transport) as client:
            params = {'startPeriod': start.isoformat(), 'endPeriod': end.isoformat(), 'format': 'csvdata'}
            response = await request_gate.get(client, SOURCE, 'fx', url, params=params)
            if response.status_code >= 500:
                await asyncio.sleep(0.25)
                response = await request_gate.get(client, SOURCE, 'fx', url, params=params)
            if response.status_code == 404:
                return []
            response.raise_for_status()
    except httpx.HTTPError:
        raise ProviderError('Taxas de referência do BCE temporariamente indisponíveis.') from None
    reader = DictReader(StringIO(response.text))
    expected = {'FREQ': 'D', 'CURRENCY': unit, 'CURRENCY_DENOM': 'EUR', 'EXR_TYPE': 'SP00', 'EXR_SUFFIX': 'A'}
    if not reader.fieldnames or not (set(expected) | {'TIME_PERIOD', 'OBS_VALUE'}) <= set(reader.fieldnames):
        raise ProviderDataError('Formato das taxas do BCE inválido.')
    rows = {}
    try:
        for row in reader:
            stamp = date.fromisoformat(row['TIME_PERIOD'])
            rate = Decimal(row['OBS_VALUE'])
            if (any(row[key] != value for key, value in expected.items()) or not start <= stamp <= end
                    or stamp in rows or not rate.is_finite() or rate <= 0):
                raise ValueError()
            rows[stamp] = {'date': stamp.isoformat(), 'close': format(rate, 'f')}
    except (KeyError, TypeError, ValueError, InvalidOperation):
        raise ProviderDataError('Observações cambiais do BCE inválidas.') from None
    return [rows[day] for day in sorted(rows)]
