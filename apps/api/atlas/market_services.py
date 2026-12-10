from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from sqlalchemy import delete, func, or_, select
from sqlalchemy.dialects.postgresql import insert
from typing import Literal
from .db import Cache, EtfSnapshot, Instrument, MarketCloseCoverage, QuoteObservation
from .ecb_fx import SOURCE as ECB_SOURCE, reference_rates
from .engine import FxLookup, IncompleteData
from .ledger_queries import listing_history
from .market_prices import daily_bar
from .market_sessions import market_session, missing_sessions
from .provider import EODHD, ProviderAccessError, ProviderDataError, ProviderError, cached, provider_error_code
from .twelve_data import TwelveData


DailyCurrency = Literal['USD', 'EUR', 'GBP']


provider=EODHD()


twelve_data = TwelveData()


def archive_etf_profile(db, symbol, result):
    profile = result['data']
    if result['stale'] or str(profile.get('kind')).upper() != 'ETF' or not profile.get('holdings'):
        return None
    stamp = datetime.fromisoformat(result['fetched_at'])
    db.execute(insert(EtfSnapshot).values(instrument_id=symbol, observed_on=stamp.date(), fetched_at=stamp,
                                          profile=profile).on_conflict_do_nothing())
    db.commit()
    return stamp.date().isoformat()


def validated_closes(data, currency):
    try:
        rows = sorted((daily_bar(row) for row in data), key=lambda row: row['date'])
        dates = [date.fromisoformat(row['date']) for row in rows]
    except (AttributeError, KeyError, TypeError, ValueError):
        raise ProviderDataError('Observações EOD indisponíveis ou inválidas.') from None
    if currency and any(row.get('currency', currency) != currency for row in rows):
        raise ProviderDataError('A moeda dos fechos diverge da moeda do listing.')
    if len(dates) != len(set(dates)):
        raise ProviderDataError('A fonte devolveu mais de um fecho para a mesma data.')
    return rows, dates


def saved_close_window(db, symbol, start, end, currency, *, allow_partial):
    prefix = f'eod:{symbol}:'
    first = func.substr(Cache.key, len(prefix) + 1, 10)
    last = func.substr(Cache.key, len(prefix) + 12, 10)
    start_text, end_text = start.isoformat(), end.isoformat()
    covers = (first <= start_text) & (last >= end_text)
    overlap = (first <= end_text) & (last >= start_text)
    candidates = db.scalars(select(Cache).where(Cache.key.startswith(prefix, autoescape=True),
        overlap if allow_partial else covers).order_by(covers.desc(), last.desc(), Cache.fetched_at.desc()).limit(12))
    for record in candidates:
        try:
            rows, dates = validated_closes(record.payload.get('data', []), currency)
            fetched = datetime.fromisoformat(record.fetched_at)
            cached_start, cached_end = record.key[len(prefix):].split(':', 1)
        except (AttributeError, ProviderDataError, TypeError, ValueError):
            continue
        matching = [(row, day) for row, day in zip(rows, dates) if start <= day <= end]
        if not matching or fetched.tzinfo is None or not record.payload.get('source'):
            continue
        data, observed = zip(*matching)
        result = {'source': record.payload['source'], 'cached': True, 'stale': True, 'fetched_at': record.fetched_at,
                  'cache_age_seconds': max(0, int((datetime.now(timezone.utc) - fetched).total_seconds())),
                  'cache_ttl_seconds': 3600}
        return result, list(data), list(observed), cached_start > start_text or cached_end < end_text


async def get_prices(db, symbol, start, end, *, commit=True, allow_partial_cache=False):
    listing = db.get(Instrument, symbol)
    currency = 'USD' if symbol == 'EURUSD.FOREX' else listing.currency if listing else None

    async def fetch_prices():
        rows = await provider.prices(symbol, start.isoformat(), end.isoformat())
        return validated_closes(rows, currency)[0]

    partial = False
    try:
        result = await cached(db, f'eod:{symbol}:{start}:{end}', fetch_prices, commit=commit)
        rows, dates = validated_closes(result['data'], currency)
    except ProviderError as error:
        saved = saved_close_window(db, symbol, start, end, currency, allow_partial=allow_partial_cache)
        if saved is None:
            raise
        result, rows, dates, partial = saved
        result.update(warning_code=provider_error_code(error), warning=(
            'Não foi possível atualizar o histórico completo. A mostrar os fechos já guardados.'
            if partial else 'Não foi possível atualizar o histórico. A mostrar os fechos já guardados.'))
    if dates and not result['stale'] and commit:
        coverage = MarketCloseCoverage
        table = coverage.__table__
        record = insert(coverage).values(instrument_id=symbol, source=result['source'], first_date=dates[0],
                                        last_date=dates[-1], checked_at=datetime.fromisoformat(result['fetched_at']))
        updated = record.excluded
        db.execute(record.on_conflict_do_update(index_elements=[table.c.instrument_id, table.c.source],
            set_={'first_date': func.least(table.c.first_date, updated.first_date),
                  'last_date': func.greatest(table.c.last_date, updated.last_date),
                  'checked_at': func.greatest(table.c.checked_at, updated.checked_at)},
            where=or_(updated.first_date < table.c.first_date, updated.last_date > table.c.last_date,
                      updated.checked_at > table.c.checked_at)))
        db.commit()
    gaps = [{'after': left.isoformat(), 'before': right.isoformat(), 'days_without_observations': (right - left).days - 1}
            for left, right in zip(dates, dates[1:]) if (right - left).days > 7]
    return {**result, 'data': rows, 'as_of': rows[-1]['date'] if rows else None, 'price_basis': 'raw close; adjusted_close separado',
            'coverage': {'requested_start': start, 'requested_end': end, 'first': rows[0]['date'] if rows else None,
                         'last': rows[-1]['date'] if rows else None, 'gaps': gaps, 'partial': partial,
                         'missing_sessions': missing_sessions(symbol, dates, start, end, datetime.now(timezone.utc))}}


async def recorded_quote(db, symbol):
    now = datetime.now(timezone.utc)
    session = market_session(symbol, now)
    previous_close = session.get('previous_close')
    next_open = session.get('opens_at') if session['status'] == 'before_open' else None
    closed_long = previous_close and now - previous_close >= timedelta(minutes=30)
    opening_soon = next_open and next_open - now < timedelta(minutes=10)
    refresh_after = 300 if closed_long and not opening_soon else 60
    result = await cached(db, 'quote:' + symbol, lambda: provider.quote(symbol), refresh_after)
    if not result['cached']:
        observation = result['data'][0]
        cutoff = (datetime.now(timezone.utc) - timedelta(days=7)).isoformat()
        db.execute(delete(QuoteObservation).where(QuoteObservation.stamp < cutoff))
        if observation['as_of'] >= cutoff:
            statement = insert(QuoteObservation).values(
                instrument_id=symbol, stamp=observation['as_of'], price=Decimal(observation['price']))
            db.execute(statement.on_conflict_do_update(
                index_elements=['instrument_id', 'stamp'], set_={'price': statement.excluded.price}))
        db.commit()
    return {**result, 'refresh_after_seconds': refresh_after}


async def get_intraday(db, symbol, start, end):
    alternate = None
    routing = []
    if twelve_data.supports(symbol):
        try:
            result = await cached(db, 'twelve:intraday:1m:' + symbol,
                                  lambda: twelve_data.intraday(symbol, start, end), 300,
                                  source=twelve_data.source)
            if result['data'] and not result['stale']:
                return {**result, 'routing': ['Twelve Data devolveu barras de um minuto.']}
            if result['data']:
                alternate = result
                routing.append('As barras em cache da Twelve Data estão desatualizadas.')
            else:
                routing.append('A Twelve Data não devolveu barras para o período.')
        except ProviderError:
            routing.append('Barras indisponíveis na Twelve Data para este listing.')
    else:
        routing.append('O adaptador Twelve Data não está ativo para este listing.')
    try:
        result = await cached(db, 'intraday:1m:' + symbol,
                              lambda: provider.intraday(symbol, start, end), 300)
        if result['data']:
            status = 'A EODHD devolveu barras de um minuto.'
            if result['stale']:
                status = 'Usam-se barras de um minuto em cache da EODHD. A cache está desatualizada.'
            return {**result, 'routing': [*routing, status]}
        routing.append('A EODHD não devolveu barras para o período.')
    except ProviderAccessError:
        routing.append('A EODHD recusou o acesso às barras de um minuto para este listing.')
    except ProviderError:
        routing.append('Barras indisponíveis na EODHD para este listing.')
    if alternate is not None:
        return {**alternate, 'routing': [*routing, 'Usam-se as barras disponíveis em cache da Twelve Data.']}
    snapshot = None
    try:
        snapshot = await recorded_quote(db, symbol)
    except ProviderError:
        pass
    window = [datetime.fromtimestamp(value, timezone.utc).isoformat() for value in (start, end)]
    rows = db.scalars(select(QuoteObservation).where(
        QuoteObservation.instrument_id == symbol, QuoteObservation.stamp.between(*window)
    ).order_by(QuoteObservation.stamp))
    return {'data': [{'date': row.stamp, 'close': str(row.price)} for row in rows],
            'source': 'EODHD · cotações recolhidas', 'sampled': True,
            'fetched_at': snapshot['fetched_at'] if snapshot else None,
            'stale': snapshot is None or snapshot['stale'],
            'routing': [*routing, 'Usam-se as cotações recolhidas disponíveis para o período.']}


async def split_schedule(db, ledger, end, *, commit=True, require_provider=False):
    if not provider.token and not require_provider:
        return {}
    first_by_symbol = {}
    for trade in ledger:
        if trade.date < end:
            first_by_symbol[trade.instrument_id] = min(first_by_symbol.get(trade.instrument_id, trade.date), trade.date)
    schedule = {}
    timeline = listing_history(db)
    for symbol, first in first_by_symbol.items():
        schedule[symbol] = []
        for listing, start, through in timeline.segments(symbol, first + timedelta(days=1), end):
            result = await cached(db, f'splits:v2:{listing}:{start}:{through}',
                                  lambda: provider.splits(listing, start.isoformat(), through.isoformat()), 86400, commit=commit)
            if result['stale']:
                raise IncompleteData(f'{listing}: a cobertura de splits está desatualizada.')
            schedule[symbol].extend((date.fromisoformat(row['date']), Decimal(row['new']) / Decimal(row['old']))
                                    for row in result['data'] if start.isoformat() <= row['date'] <= through.isoformat())
    return schedule


async def daily_fx(db, units, target, start, end):
    pairs = {frozenset((unit, target)) for unit in units} & FxLookup.pairs.keys()
    if not pairs:
        return {}, []
    if pairs == {frozenset(('USD', 'EUR'))}:
        try:
            result = await get_prices(db, 'EURUSD.FOREX', start, end)
        except ProviderError:
            result = None
        if result and result['data']:
            return {'EURUSD': result['data']}, [{'instrument': 'EURUSD.FOREX', **{k: v for k, v in result.items() if k != 'data'}}]
    return await ecb_fx(db, pairs, start, end)


async def ecb_fx(db, pairs, start, end):

    rates, metadata = {}, []
    for unit in sorted(set().union(*pairs) - {'EUR'}):
        pair = 'EUR' + unit
        result = await cached(db, f'ecb-fx:{pair}:{start}:{end}', lambda: reference_rates(unit, start, end),
                              ttl=3600, source=ECB_SOURCE)
        rates[pair] = result['data']
        metadata.append({'instrument': pair + '.ECB', **{k: v for k, v in result.items() if k != 'data'}})
    if 'EURUSD' in rates and 'EURGBP' in rates:
        usd = {row['date']: Decimal(row['close']) for row in rates['EURUSD']}
        rates['USDGBP'] = [{'date': row['date'], 'close': str(Decimal(row['close']) / usd[row['date']])}
                           for row in rates['EURGBP'] if row['date'] in usd]
    return rates, metadata
