import asyncio
import os
import re
from time import monotonic
from typing import Protocol
from urllib.parse import quote
from datetime import date, datetime, timedelta, timezone
import httpx
from sqlalchemy.dialects.postgresql import insert
from .db import Cache, MarketProviderAttempt
from .dividend_revisions import dividend_snapshot_revisions
from .fundamentals import earnings_events, fiscal_report
from .etf_research import fund_terms
from .market_capabilities import attempt_scope, record_attempt
from .market_prices import daily_bar
from .telemetry import ProviderRequestGate, market_event

class ProviderError(Exception):
    pass

class ProviderAccessError(ProviderError):
    pass


class ProviderQuotaError(ProviderError):
    pass


class ProviderNoCoverageError(ProviderError):
    pass


class ProviderDataError(ProviderError):
    pass


def provider_error_code(error):
    if isinstance(error, ProviderQuotaError):
        return 'quota'
    if isinstance(error, ProviderAccessError):
        return 'access'
    if isinstance(error, ProviderNoCoverageError):
        return 'no_coverage'
    if isinstance(error, ProviderDataError):
        return 'invalid_data'
    return 'unavailable'


PRICE_RETRY_DELAY = timedelta(minutes=15)
PRICE_REFUSALS = {
    'access': (ProviderAccessError, 'O fornecedor recusou o acesso a estes preços.'),
    'no_coverage': (ProviderNoCoverageError, 'O fornecedor não tem cobertura para estes preços.'),
}


def cooldown_seconds(response):
    retry = response.headers.get('Retry-After', '')
    return max(30, int(retry)) if retry.isascii() and retry.isdigit() and len(retry) <= 8 else 60


class MarketDataProvider(Protocol):
    async def search(self, query: str, *, exchange: str | None = None): ...
    async def prices(self, symbol: str, start: str, end: str): ...
    async def dividends(self, symbol: str, start: str, end: str): ...

class EODHD:
    def __init__(self, token=None, transport=None):
        self.token = token if token is not None else os.getenv('EODHD_API_KEY', '')
        self.transport = transport
        self.cooldown_until = 0.0
        self.request_gate = ProviderRequestGate()

    async def exchange_countries(self):
        rows = await self.request('exchanges-list/', {})
        return {row['Code']: row['Country'] for row in rows if isinstance(row, dict)
                and isinstance(row.get('Code'), str) and isinstance(row.get('CountryISO2'), str)
                and len(row['CountryISO2']) == 2 and isinstance(row.get('Country'), str)
                and row['Country'].strip() and row['Country'].casefold() != 'unknown'}

    async def request(self, path, params, *, object_response=False):
        if not self.token:
            raise ProviderError('Configure EODHD_API_KEY no servidor para obter dados reais.')
        if monotonic() < self.cooldown_until:
            raise ProviderQuotaError('A EODHD limitou os pedidos. A atualização será retomada após a pausa.')
        try:
            async with asyncio.timeout(22):
                return await self._request(path, params, object_response=object_response)
        except TimeoutError:
            raise ProviderError('O fornecedor demorou demasiado a responder.') from None

    async def _request(self, path, params, *, object_response):
        async with httpx.AsyncClient(base_url='https://eodhd.com/api/', timeout=12, transport=self.transport) as client:
            for attempt in range(3):
                try:
                    category = path.split('/', 1)[0]
                    if category == 'eod' and path.endswith('.FOREX'):
                        category = 'fx'
                    response = await self.request_gate.get(client, 'EODHD', category, path,
                                                           params={**params,'api_token':self.token,'fmt':'json'})
                    if response.status_code in {401, 403}:
                        raise ProviderAccessError('Fornecedor recusou o acesso à série. Verifique a credencial e o plano.')
                    if response.status_code == 404:
                        raise ProviderNoCoverageError('O fornecedor não disponibiliza este recurso para o pedido.')
                    if response.status_code == 429:
                        self.cooldown_until = monotonic() + cooldown_seconds(response)
                        raise ProviderQuotaError('A EODHD limitou os pedidos. A atualização será retomada após a pausa.')
                    if 400 <= response.status_code < 500:
                        raise ProviderError('O fornecedor recusou este pedido de dados.')
                    if response.status_code >= 500:
                        if attempt < 2:
                            await asyncio.sleep(.25 * 2**attempt)
                            continue
                    response.raise_for_status()
                    body = response.json(parse_float=str)
                    if not isinstance(body, dict if object_response else list):
                        raise ValueError('Expected list')
                    return body
                except ValueError:
                    if attempt == 2:
                        raise ProviderDataError('O fornecedor devolveu dados num formato inválido.') from None
                    await asyncio.sleep(.25 * 2**attempt)
                except httpx.HTTPError:
                    if attempt == 2:
                        raise ProviderError('O fornecedor está temporariamente indisponível.') from None
                    await asyncio.sleep(.25 * 2**attempt)

    async def quote(self, symbol):
        from decimal import Decimal
        row = await self.request('real-time/'+quote(symbol, safe=''), {}, object_response=True)
        try:
            price = Decimal(str(row['close']))
            timestamp = int(row['timestamp'])
            if not price.is_finite() or price <= 0 or timestamp <= 0:
                raise ValueError()
            return [{'price': str(price), 'as_of': datetime.fromtimestamp(timestamp, timezone.utc).isoformat()}]
        except (KeyError, TypeError, ValueError, ArithmeticError, OverflowError, OSError):
            raise ProviderError('Cotação indisponível para este ativo.') from None

    async def intraday(self, symbol, start, end):
        from decimal import Decimal
        rows = await self.request('intraday/'+quote(symbol, safe=''),
                                  {'interval': '1m', 'from': start, 'to': end})
        result = []
        try:
            for row in rows:
                timestamp = int(row['timestamp'])
                close = Decimal(str(row['close']))
                if not start <= timestamp <= end or not close.is_finite() or close <= 0:
                    raise ValueError()
                result.append({'date': datetime.fromtimestamp(timestamp, timezone.utc).isoformat(),
                               'close': str(close)})
            if len({row['date'] for row in result}) != len(result):
                raise ValueError()
            return sorted(result, key=lambda row: row['date'])
        except (KeyError, TypeError, ValueError, ArithmeticError, OverflowError, OSError):
            raise ProviderError('Histórico intradiário indisponível ou inválido.') from None

    async def symbol_changes(self, start, end):
        rows = await self.request('symbol-change-history', {'from': start, 'to': end, 'ex': 'US'})
        changes = []
        try:
            for row in rows:
                if row['exchange'] != 'US' or not start <= row['effective'] <= end:
                    continue
                old, new = row['old_symbol'], row['new_symbol']
                if not all(re.fullmatch(r'[A-Z0-9^_.-]{1,70}', value) for value in (old, new)):
                    raise ValueError()
                changes.append({'old_symbol': old + '.US', 'new_symbol': new + '.US', 'effective': row['effective']})
        except (KeyError, TypeError, ValueError):
            raise ProviderError('Resposta de mudanças de ticker inválida.') from None
        return changes

    async def search(self, query, *, exchange=None):
        params = {'limit': 30}
        if exchange:
            params['exchange'] = exchange
        rows = await self.request('search/'+quote(query,safe=''), params)
        return self.listing_metadata(rows)

    async def exchange_listings(self, exchange):
        rows = await self.request('exchange-symbol-list/' + quote(exchange, safe=''), {})
        return self.listing_metadata(rows, exchange=exchange)

    @staticmethod
    def listing_metadata(rows, *, exchange=None):
        results = []
        try:
            for row in rows:
                if not row.get('Currency'):
                    continue
                market = exchange or row['Exchange']
                instrument = {'id': row['Code'] + '.' + market, 'name': row['Name'],
                              'currency': row['Currency'], 'exchange': market}
                isin = row.get('ISIN')
                instrument_type = row.get('Type')
                if isinstance(isin, str) and re.fullmatch(r'[A-Z]{2}[A-Z0-9]{9}[0-9]', isin):
                    instrument['isin'] = isin
                if isinstance(instrument_type, str) and instrument_type.strip():
                    instrument['instrument_type'] = instrument_type.strip()
                if isinstance(row.get('isPrimary'), bool):
                    instrument['primary_listing'] = row['isPrimary']
                results.append(instrument)
            return results
        except (AttributeError, KeyError, TypeError):
            raise ProviderError('Resposta de pesquisa inválida') from None

    async def financial_statements(self, symbol):
        payload = await self.request('v1.1/fundamentals/' + quote(symbol, safe=''), {'filter': 'General,Financials,Highlights,Valuation'},
                                     object_response=True)
        return fiscal_report(payload)

    async def results_calendar(self, symbol, start, end, today):
        payload = await self.request('calendar/earnings', {'symbols': symbol, 'from': start, 'to': end}, object_response=True)
        if not isinstance(payload.get('earnings'), list):
            raise ProviderError('Resposta de resultados anunciados inválida.')
        return earnings_events(payload['earnings'], symbol, start, end, today)

    async def listing_status(self, symbol):
        payload = await self.request('v1.1/fundamentals/' + quote(symbol, safe=''), {'filter': 'General'},
                                     object_response=True)
        general = payload.get('General', payload)
        flag = general.get('IsDelisted') if isinstance(general, dict) else None
        if flag is False:
            return {'status': 'active', 'last_trading_date': None}
        if flag is not True:
            return {'status': 'unknown', 'last_trading_date': None, 'warning': 'O fornecedor não publicou o estado do listing.'}
        day = None
        raw = general.get('DelistedDate')
        if isinstance(raw, str):
            try:
                observed = date.fromisoformat(raw)
                if observed <= date.today():
                    day = observed.isoformat()
            except ValueError:
                pass
        return {'status': 'inactive', 'last_trading_date': day}

    async def allocation_profile(self, symbol):
        from decimal import Decimal, InvalidOperation
        payload = await self.request('v1.1/fundamentals/' + quote(symbol, safe=''),
                                     {'filter': 'General,ETF_Data'}, object_response=True)
        general = payload.get('General')
        if not isinstance(general, dict):
            raise ProviderError('Classificação indisponível para este ativo.')

        def label(row, field):
            value = row.get(field)
            return value.strip() if isinstance(value, str) and value.strip().lower() not in {'', 'na', 'n/a', 'none', '-'} else None

        kind = label(general, 'Type')
        profile = {'kind': kind, 'sector': label(general, 'Sector'),
                   'industry': label(general, 'Industry'), 'country': label(general, 'CountryName'),
                   'provider_updated_at': label(general, 'UpdatedAt'), 'holdings': [], 'holdings_scope': None}
        cik = label(general, 'CIK')
        if cik and cik.isascii() and cik.isdigit() and int(cik):
            profile['issuer_id'] = 'sec-cik:' + cik.lstrip('0')
        etf = payload.get('ETF_Data') or {}
        if kind and kind.upper() == 'ETF' and isinstance(etf, dict):
            profile['fund_terms'] = fund_terms(etf, general.get('ISIN'))
        holdings = etf.get('Holdings') if isinstance(etf, dict) else None
        if not holdings and isinstance(etf, dict):
            holdings = etf.get('Top_10_Holdings')
            if holdings:
                profile['holdings_scope'] = 'top_10'
        if kind and kind.upper() == 'ETF' and isinstance(holdings, dict):
            profile['holdings_scope'] = profile['holdings_scope'] or 'reported'
            for ticker, row in holdings.items():
                if not isinstance(row, dict):
                    continue
                try:
                    weight = Decimal(str(row.get('Assets_%')))
                except InvalidOperation:
                    continue
                if weight.is_finite() and 0 < weight <= 100:
                    profile['holdings'].append({'ticker': ticker, 'weight': str(weight),
                        'name': label(row, 'Name'), 'sector': label(row, 'Sector'), 'industry': label(row, 'Industry'),
                        'country': label(row, 'Country') or label(row, 'CountryISO'), 'region': label(row, 'Region')})
        if kind and kind.upper() == 'ETF' and isinstance(etf, dict):
            total = etf.get('Holdings_Count')
            if str(total).isascii() and str(total).isdigit():
                profile['holdings_total'] = int(total)
            profile['breakdown'] = etf_equity_breakdown(etf)
            profile['holdings_weight'] = str(sum((Decimal(row['weight']) for row in profile['holdings']), Decimal(0)))
        return profile

    async def prices(self, symbol, start, end):
        rows = await self.request('eod/'+quote(symbol,safe=''), {'from':start,'to':end,'period':'d','order':'a'})
        try:
            for row in rows:
                date.fromisoformat(row['date'])
            if len({r['date'] for r in rows}) != len(rows):
                raise ProviderDataError('A fonte devolveu mais de um fecho para a mesma data.')
            if any(not start <= r['date'] <= end for r in rows):
                raise ValueError()
            return sorted((daily_bar(row) for row in rows), key=lambda row: row['date'])
        except (AttributeError, KeyError, TypeError, ValueError, ArithmeticError):
            raise ProviderDataError('Resposta EOD inválida') from None

    async def splits(self, symbol, start, end):
        from datetime import date
        from decimal import Decimal
        rows = await self.request('splits/' + quote(symbol, safe=''), {'from': start, 'to': end})
        try:
            events = {}
            for row in rows:
                day = date.fromisoformat(row['date']).isoformat()
                new, old = map(Decimal, row['split'].split('/'))
                if day in events or not start <= day <= end or not all(value.is_finite() and value > 0 for value in (new, old)):
                    raise ValueError()
                events[day] = {'date': day, 'new': str(new), 'old': str(old)}
            return [events[day] for day in sorted(events)]
        except (AttributeError, ArithmeticError, KeyError, TypeError, ValueError):
            raise ProviderError('Histórico de splits inválido.') from None

    async def dividends(self, symbol, start, end):
        from datetime import date
        from decimal import Decimal

        rows = await self.request('div/'+quote(symbol,safe=''), {'from':start,'to':end})
        data = []
        try:
            for row in rows:
                ex_date = date.fromisoformat(row['date']).isoformat()
                if not start <= ex_date <= end:
                    raise ValueError()
                payment = row.get('paymentDate')
                currency = row.get('currency')
                if not isinstance(currency, str) or len(currency) != 3 or not currency.isascii() or not currency.isalpha():
                    currency = None
                amount = Decimal(str(row['unadjustedValue'])) if row.get('unadjustedValue') is not None else None
                adjusted = Decimal(str(row['value'])) if row.get('value') is not None else None
                if amount is not None and (not amount.is_finite() or amount < 0):
                    raise ValueError()
                if adjusted is not None and (not adjusted.is_finite() or adjusted < 0):
                    raise ValueError()
                event = {'date':ex_date,'payment_date':date.fromisoformat(payment).isoformat() if payment else None,
                             'adjusted_per_share':str(adjusted) if adjusted is not None else None,
                             'amount_per_share':str(amount) if amount is not None else None,'currency':currency.upper() if currency else None}
                period = row.get('period')
                if isinstance(period, str) and period.strip():
                    event['period'] = period.strip()
                if row.get('declarationDate'):
                    event['declared_at'] = date.fromisoformat(row['declarationDate']).isoformat()
                if row.get('recordDate'):
                    event['record_date'] = date.fromisoformat(row['recordDate']).isoformat()
                data.append(event)
        except (KeyError,TypeError,ValueError,ArithmeticError):
            raise ProviderError('Resposta de dividendos inválida') from None
        return data

    async def upcoming_dividends(self, symbol, start, end):
        from datetime import date
        result = await self.request('calendar/dividends', {
            'filter[symbol]': symbol, 'filter[date_from]': start, 'filter[date_to]': end,
        }, object_response=True)
        try:
            if result['links']['next']:
                raise ValueError()
            days = {date.fromisoformat(row['date']).isoformat() for row in result['data'] if row['symbol'] == symbol}
            return sorted(day for day in days if start <= day <= end)
        except (KeyError, TypeError, ValueError):
            raise ProviderError('Calendário de dividendos inválido ou incompleto.') from None

def etf_equity_breakdown(etf):
    from decimal import Decimal, InvalidOperation

    def decimal(row, field):
        value = Decimal(str(row[field]))
        if not value.is_finite() or not 0 <= value <= 100:
            raise ValueError()
        return value

    try:
        stock = [row for label, row in etf['Asset_Allocation'].items() if label.lower().startswith('stock')]
        if not stock or any(decimal(row, 'Short_%') != 0 for row in stock):
            return {}
        share = sum(decimal(row, 'Net_Assets_%') for row in stock)
        if not 0 < share <= 100:
            return {}
    except (AttributeError, KeyError, InvalidOperation, TypeError, ValueError):
        return {}
    breakdown = {}
    for field, mode in [('Sector_Weights', 'sector'), ('World_Regions', 'region')]:
        try:
            weights = {label: decimal(row, 'Equity_%') for label, row in etf[field].items()
                       if isinstance(row, dict) and row.get('Equity_%') is not None}
            total = sum(weights.values())
            if 0 < total <= Decimal('100.1'):
                breakdown[mode] = {label: str(weight * share / max(total, 100)) for label, weight in weights.items()}
        except (AttributeError, KeyError, InvalidOperation, TypeError, ValueError):
            continue
    cap = etf.get('Market_Capitalisation')
    if isinstance(cap, dict):
        try:
            weights = {label: decimal(cap, label) for label in ('Mega', 'Big', 'Medium', 'Small', 'Micro')
                       if cap.get(label) is not None}
            total = sum(weights.values())
            if 0 < total <= Decimal('100.1'):
                breakdown['capitalization'] = {label: str(weight * share / max(total, 100))
                                               for label, weight in weights.items()}
        except (InvalidOperation, TypeError, ValueError):
            pass
    return breakdown


_pending_fetches = {}
market_checks = {}


async def fetch_once(key, fetch):
    lookup = (asyncio.get_running_loop(), key)
    task = _pending_fetches.get(lookup)
    if task is None:
        task = asyncio.create_task(fetch())
        _pending_fetches[lookup] = task

        def clear(finished):
            _pending_fetches.pop(lookup, None)
            if not finished.cancelled():
                finished.exception()

        task.add_done_callback(clear)
    return await asyncio.shield(task)


async def cached(db, key, fetch, ttl=3600, *, source='EODHD', commit=True):
    started = monotonic()
    record = db.get(Cache,key)
    now=datetime.now(timezone.utc)
    age = max(0, int((now - datetime.fromisoformat(record.fetched_at)).total_seconds())) if record else 0
    cache_policy = {'cache_age_seconds': age, 'cache_ttl_seconds': ttl}
    category = 'intraday' if key.startswith('twelve:intraday:') else key.split(':', 1)[0]
    if key.startswith('eod:EURUSD.FOREX:'):
        category = 'fx'
    if category == 'div-v2':
        category = 'div'
    if record and (now-datetime.fromisoformat(record.fetched_at)).total_seconds() < ttl:
        market_event(source, category, 'hit', round((monotonic() - started) * 1000, 1))
        return {**record.payload, **cache_policy, 'cached':True,'stale':False,'fetched_at':record.fetched_at}
    scope = attempt_scope(key) if commit else None
    if scope and category in ('quote', 'intraday'):
        attempt = db.get(MarketProviderAttempt, (scope[0], source, scope[1]))
        if attempt and attempt.outcome in PRICE_REFUSALS and now - attempt.checked_at < PRICE_RETRY_DELAY:
            error, warning = PRICE_REFUSALS[attempt.outcome]
            if record:
                return {**record.payload, **cache_policy, 'cached': True, 'stale': True, 'fetched_at': record.fetched_at,
                        'warning': warning, 'warning_code': attempt.outcome}
            raise error(warning)
    try:
        data=await fetch_once(key, fetch)
    except ProviderError as error:
        status = provider_error_code(error)
        market_event(source, category, status, round((monotonic() - started) * 1000, 1))
        market_checks[source, category] = {'status': status, 'checked_at': now.isoformat(), 'using_cache': record is not None}
        if scope:
            record_attempt(db, scope, source, status, now, using_cache=bool(record and record.payload.get('data')))
        if record:
            return {**record.payload, **cache_policy, 'cached':True,'stale':True,'fetched_at':record.fetched_at,
                    'warning':str(error), 'warning_code':status}
        raise
    outcome = 'available' if data else 'empty'
    market_event(source, category, outcome, round((monotonic() - started) * 1000, 1))
    market_checks[source, category] = {'status': outcome,
                                      'checked_at': now.isoformat(), 'using_cache': False}
    payload={'data':data,'source':source}
    if commit and key.startswith('div-v2:'):
        listing = key.split(':', 2)[1]
        payload['revisions'] = dividend_snapshot_revisions(db, listing, source, data, now)
    envelope = {**payload, 'cache_age_seconds': 0, 'cache_ttl_seconds': ttl, 'cached': False,
                'stale': False, 'fetched_at': now.isoformat()}
    if not commit:
        return envelope
    statement = insert(Cache).values(key=key, payload=payload, fetched_at=now.isoformat())
    db.execute(statement.on_conflict_do_update(index_elements=['key'],
        set_={'payload': statement.excluded.payload, 'fetched_at': statement.excluded.fetched_at},
        where=Cache.fetched_at <= statement.excluded.fetched_at))
    if scope:
        record_attempt(db, scope, source, outcome, now)
    db.commit()
    return envelope
