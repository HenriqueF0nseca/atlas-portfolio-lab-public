from fastapi import APIRouter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import Response
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session as DBSession
from typing import Literal
from unicodedata import normalize
import re
from .report_contracts import CSV_RESPONSE
from .db import Cache, EtfSnapshot, Instrument, ListingRename, Watch
from .dependencies import db_session, instrument, interval
from .dividends import dividend_issuers
from .ecb_fx import SOURCE as ECB_SOURCE
from .engine import FxLookup, IncompleteData
from .etf_research import compare_holdings, fund_terms, holdings_weights, overlapping_holdings
from .fundamentals import listing_class
from .ledger_queries import listing_history
from .listing_history import NewListingRename
from .market_capabilities import InstrumentCapabilities, instrument_capabilities
from .market_prices import describe_price_coverage, price_ranges, price_series_csv
from .market_services import (
    DailyCurrency,
    archive_etf_profile,
    daily_fx,
    get_intraday,
    get_prices,
    provider,
    recorded_quote,
    twelve_data,
)
from .market_sessions import market_session
from .performance import benchmark_values
from .provider import ProviderAccessError, ProviderError, cached, fetch_once
from .valuation_routes import evaluation_period, valuation_source


router = APIRouter(tags=['Market data'])


@router.get('/api/v1/instruments/search')
async def search(q:str=Query(min_length=1,max_length=100),db:DBSession=Depends(db_session),
                 exchange: str | None = Query(default=None, pattern=r'^[A-Z0-9]{2,12}$')):
    query = normalize('NFC', q.strip())
    term = query.casefold()
    if not term:
        raise HTTPException(422, 'Indique um ticker, nome ou ISIN.')
    if exchange:
        result = await cached(db, f'search:exchange:v1:{exchange}:{term}',
                              lambda: provider.search(query, exchange=exchange), 300)
    else:
        result = await cached(db, 'search:v2:' + term, lambda: provider.search(query), 300)

    def rank(item):
        symbol = item['id'].casefold()
        if term == symbol or term == (item.get('isin') or '').casefold():
            return 0, item.get('primary_listing') is not True
        if term == symbol.rsplit('.', 1)[0]:
            return 1, item.get('primary_listing') is not True
        return 2, False

    for item in result['data']:
        if re.fullmatch(r'[A-Za-z0-9^_.-]{1,80}',item['id']):
            db.merge(Instrument(**item))
    db.commit()
    return {**result, 'data': sorted(result['data'], key=rank)}


@router.get('/api/v1/instruments/exchange-countries')
async def market_exchange_countries(db: DBSession = Depends(db_session)):
    return await cached(db, 'exchange-countries:v1', provider.exchange_countries, 86400)


@router.get('/api/v1/instruments/issuer-groups')
def instrument_issuer_groups(symbols: list[str] = Query(min_length=1, max_length=60), db: DBSession = Depends(db_session)):
    if any(not re.fullmatch(r'[A-Za-z0-9^_.-]{1,80}', symbol) for symbol in symbols):
        raise HTTPException(422, 'Código de ativo inválido.')
    keys = {f'allocation-profile:v3:{symbol}': symbol for symbol in symbols}
    profiles = {keys[row.key]: row.payload.get('data', {}) for row in db.scalars(select(Cache).where(Cache.key.in_(keys)))
                if row.payload.get('source') == 'EODHD' and isinstance(row.payload.get('data'), dict)}
    listings = {symbol: {} for symbol in symbols}
    for row in db.scalars(select(Instrument).where(Instrument.id.in_(symbols))):
        listings[row.id] = {'name': row.name, 'isin': row.isin,
                            'type': profiles.get(row.id, {}).get('kind') or row.instrument_type}
    identities = {symbol: profile.get('issuer_id') for symbol, profile in profiles.items() if isinstance(profile, dict)}
    return {'data': dividend_issuers(listings, identities)}


@router.get('/api/v1/instruments/metadata')
async def instrument_metadata(symbols: list[str] = Query(min_length=1, max_length=60), db: DBSession = Depends(db_session),
                              discover: bool = False):
    if any(not re.fullmatch(r'[A-Za-z0-9^_.-]{1,80}', symbol) for symbol in symbols):
        raise HTTPException(422, 'Código de ativo inválido.')
    found = db.scalars(select(Instrument).where(Instrument.id.in_(symbols)))
    data = {row.id: row for row in found}
    if discover:
        by_exchange = {}
        discovered = {}
        for symbol in set(symbols) - data.keys():
            _, dot, exchange = symbol.rpartition('.')
            if dot and exchange in {'US', 'XETRA', 'PA', 'AS', 'LSE', 'LS'}:
                by_exchange.setdefault(exchange, set()).add(symbol)
        for exchange, wanted in sorted(by_exchange.items()):
            if len(wanted) < 3:
                continue
            try:
                items = await fetch_once(f'exchange-listings:{exchange}', lambda: provider.exchange_listings(exchange))
            except ProviderError:
                continue
            for item in items:
                if item['id'] in wanted:
                    discovered.setdefault(item['id'], item)
        if discovered:
            db.execute(insert(Instrument).on_conflict_do_nothing(index_elements=['id']),
                       [discovered[symbol] for symbol in sorted(discovered)])
            db.commit()
            data.update((row.id, row) for row in db.scalars(select(Instrument).where(Instrument.id.in_(discovered))))
    return {'data': data, 'missing': [symbol for symbol in dict.fromkeys(symbols) if symbol not in data]}


@router.get('/api/v1/instruments/etf-overlap')
def compare_etf_overlap(left: str, right: str, left_on: date, right_on: date, db: DBSession = Depends(db_session)):
    if left == right:
        raise HTTPException(422, 'Selecione dois ETFs diferentes.')
    if any(not re.fullmatch(r'[A-Za-z0-9^_.-]{1,80}', symbol) for symbol in (left, right)):
        raise HTTPException(422, 'Código de ativo inválido.')
    coverage, weights = [], []
    for symbol, day in ((left, left_on), (right, right_on)):
        instrument(db, symbol)
        snapshot = db.get(EtfSnapshot, (symbol, day))
        if snapshot is None:
            raise HTTPException(404, 'Falta uma composição na data escolhida para ' + symbol + '.')
        reported = holdings_weights(snapshot.profile.get('holdings', []))
        if reported is None:
            raise HTTPException(422, 'A composição de ' + symbol + ' tem pesos inconsistentes.')
        total = sum(reported.values(), Decimal(0))
        coverage.append({'instrument': symbol, 'observed_on': day, 'reported': total,
                         'unclassified': max(Decimal(0), Decimal(100) - total)})
        weights.append(reported)
    rows = overlapping_holdings(*weights)
    return jsonable_encoder({'data': rows, 'coverage': coverage, 'source': 'EODHD',
                             'overlap': sum((row['common'] for row in rows), Decimal(0)) if all(weights) else None},
                            custom_encoder={Decimal: str})


@router.get('/api/v1/instruments/{symbol}')
def details(symbol:str,db:DBSession=Depends(db_session)):
    item = instrument(db, symbol)
    return {**jsonable_encoder(item), 'market_session': market_session(symbol, datetime.now(timezone.utc))}


@router.get('/api/v1/instruments/{symbol}/listing-status')
async def instrument_listing_status(symbol: str, db: DBSession = Depends(db_session)):
    item = instrument(db, symbol)
    if item.exchange != 'US':
        return {'data': {'status': 'unsupported', 'warning': 'A EODHD documenta o estado de negociação para ações dos EUA.'},
                'source': 'EODHD'}
    if item.instrument_type and item.instrument_type.casefold() not in {'common stock', 'stock', 'equity'}:
        return {'data': {'status': 'unsupported', 'warning': 'A consulta está documentada para ações ordinárias dos EUA.'},
                'source': 'EODHD'}
    try:
        return await cached(db, 'listing-status:' + symbol, lambda: provider.listing_status(symbol), 86400)
    except ProviderAccessError:
        return {'data': {'status': 'unavailable', 'warning': 'A credencial ou o plano da EODHD recusou esta consulta.'},
                'source': 'EODHD'}


@router.get('/api/v1/instruments/{symbol}/etf-profile')
async def instrument_etf_profile(symbol: str, db: DBSession = Depends(db_session)):
    listing = instrument(db, symbol)
    result = await cached(db, 'etf-profile:v1:' + symbol, lambda: provider.allocation_profile(symbol), 86400)
    profile = result['data']
    if str(profile.get('kind')).upper() != 'ETF':
        raise HTTPException(422, 'O fornecedor não identifica este listing como ETF.')
    terms = profile.get('fund_terms') or {}
    confirmed = fund_terms({}, listing.isin)['distribution']
    observed_on = archive_etf_profile(db, symbol, result)
    snapshots = list(db.scalars(select(EtfSnapshot.observed_on).where(EtfSnapshot.instrument_id == symbol)
                                .order_by(EtfSnapshot.observed_on.desc()).limit(90)))
    rows = profile.get('holdings') or []
    return {'instrument': symbol, 'name': listing.name, 'isin': listing.isin,
            **terms, 'distribution': confirmed or terms.get('distribution'),
            'source': result['source'], 'fetched_at': result['fetched_at'], 'stale': result['stale'],
            'observed_on': observed_on, 'snapshots': snapshots, 'inconsistent': holdings_weights(rows) is None}


@router.get('/api/v1/instruments/{symbol}/etf-snapshots')
def compare_etf_snapshots(symbol: str, start: date, end: date, db: DBSession = Depends(db_session)):
    instrument(db, symbol)
    interval(start, end)
    if start == end:
        raise HTTPException(422, 'Selecione duas datas de composição diferentes.')
    before, after = (db.get(EtfSnapshot, (symbol, day)) for day in (start, end))
    if before is None or after is None:
        raise HTTPException(404, 'Falta uma composição na data escolhida.')
    old, new = (holdings_weights(snapshot.profile.get('holdings', [])) for snapshot in (before, after))
    if old is None or new is None:
        raise HTTPException(422, 'Composição excluída por pesos inconsistentes. Limite total de 100,1%.')
    return jsonable_encoder({'data': compare_holdings(old, new), 'from': start, 'through': end,
                             'known_before': sum(old.values(), Decimal(0)), 'known_after': sum(new.values(), Decimal(0)),
                             'scopes': [before.profile.get('holdings_scope'), after.profile.get('holdings_scope')],
                             'source': 'EODHD'}, custom_encoder={Decimal: str})


@router.get('/api/v1/instruments/{symbol}/etf-holdings')
def etf_holdings(symbol: str, observed_on: date, offset: int = Query(0, ge=0, le=100000),
                 limit: int = Query(20, ge=1, le=100), db: DBSession = Depends(db_session)):
    instrument(db, symbol)
    record = db.get(EtfSnapshot, (symbol, observed_on))
    if record is None:
        raise HTTPException(404, 'Sem composição arquivada para este listing na data indicada.')
    holdings = record.profile.get('holdings', [])
    weights = holdings_weights(holdings)
    if weights is None:
        raise HTTPException(422, 'A composição arquivada tem pesos inconsistentes.')
    names = {entry['ticker']: entry.get('name') for entry in holdings}
    ordered = sorted(weights.items(), key=lambda row: (-row[1], row[0]))
    known = sum(weights.values(), Decimal(0))
    return jsonable_encoder({'data': [{'ticker': ticker, 'name': names[ticker], 'weight': weight}
                                      for ticker, weight in ordered[offset:offset + limit]],
                             'observed_on': record.observed_on, 'source': 'EODHD',
                             'reported': len(ordered), 'total': record.profile.get('holdings_total'),
                             'scope': record.profile.get('holdings_scope'),
                             'known_weight': known, 'unclassified': max(Decimal(100) - known, Decimal(0)),
                             'next_offset': offset + limit if offset + limit < len(ordered) else None},
                            custom_encoder={Decimal: str})


@router.get('/api/v1/instruments/{symbol}/financial-statements')
async def instrument_financial_statements(symbol: str, db: DBSession = Depends(db_session)):
    instrument(db, symbol)
    result = await cached(db, 'financials:v1:' + symbol, lambda: provider.financial_statements(symbol), 86400)
    information = result['data']
    related = [row for row in information['related_listings'] if row['id'] != symbol]
    known = {item.id: item for item in db.scalars(select(Instrument).where(Instrument.id.in_([row['id'] for row in related])))}
    links = []
    for row in related:
        item = known.get(row['id'])
        classification = row['classification'] or (listing_class({'Type': item.instrument_type}) if item else None)
        links.append({**row, 'classification': classification, 'registered': item is not None,
                      'currency': item.currency if item else None})
    return {**result, 'data': {**information, 'related_listings': links}}


@router.get('/api/v1/instruments/{symbol}/results-calendar')
async def instrument_results_calendar(symbol: str, db: DBSession = Depends(db_session)):
    instrument(db, symbol)
    today = date.today()
    start, end = today - timedelta(days=90), today + timedelta(days=120)
    result = await cached(db, f'results:v1:{symbol}:{start}:{end}',
                          lambda: provider.results_calendar(symbol, start.isoformat(), end.isoformat(), today.isoformat()), 3600)
    return {**result, 'period': {'from': start, 'through': end}}


@router.get('/api/v1/instruments/{symbol}/ticker-history')
def ticker_history(symbol: str, db: DBSession = Depends(db_session)):
    instrument(db, symbol)
    timeline = listing_history(db)
    current = timeline.root(symbol)
    changes = []
    while current in timeline.next:
        change = timeline.next[current]
        changes.append(change)
        current = change.new_symbol
    return {'data': changes, 'current': timeline.active(symbol, date.today())}


@router.post('/api/v1/instruments/{symbol}/ticker-history', status_code=201)
async def register_ticker_change(symbol: str, body: NewListingRename, db: DBSession = Depends(db_session)):
    if not date(2022, 7, 22) <= body.effective <= date.today():
        raise HTTPException(422, 'A data está fora da cobertura histórica da EODHD.')
    old, new = instrument(db, symbol), instrument(db, body.new_symbol)
    if (not old.isin or old.isin != new.isin or old.currency != new.currency
        or old.exchange != 'US' or new.exchange != 'US'):
        raise HTTPException(422, 'A mudança exige dois listings dos EUA com o mesmo ISIN e moeda.')
    if not db.scalar(select(func.pg_try_advisory_xact_lock(1508187318))):
        raise HTTPException(409, 'Já está a ser confirmada outra mudança de ticker.')
    timeline = listing_history(db)
    existing = timeline.next.get(symbol)
    if existing and existing.new_symbol == body.new_symbol and existing.effective == body.effective:
        return existing
    if not timeline.can_link(symbol, body.new_symbol, body.effective):
        raise HTTPException(409, 'A alteração é incompatível com o histórico de tickers confirmado.')
    day = body.effective.isoformat()
    result = await cached(db, 'symbol-changes:' + day, lambda: provider.symbol_changes(day, day), 86400, commit=False)
    expected = {'old_symbol': symbol, 'new_symbol': body.new_symbol, 'effective': day}
    if result['stale'] or expected not in result['data']:
        raise HTTPException(422, 'A fonte não confirmou a mudança dos dois tickers nesta data.')
    row = ListingRename(**{**expected, 'effective': body.effective}, isin=old.isin, source=result['source'],
                        checked_at=datetime.fromisoformat(result['fetched_at']))
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.get('/api/v1/instruments/{symbol}/data-capabilities', response_model=InstrumentCapabilities)
def instrument_data_capabilities(symbol: str, db: DBSession = Depends(db_session)):
    listing = instrument(db, symbol)
    return instrument_capabilities(db, listing, eodhd=bool(provider.token), twelve=bool(twelve_data.token),
                                   ecb_source=ECB_SOURCE)


@router.get('/api/v1/instruments/{symbol}/prices')
async def prices(symbol:str,start:date | None=None,end:date=Query(default_factory=date.today),db:DBSession=Depends(db_session)):
    instrument(db,symbol)
    start = start or end - timedelta(days=3652)
    interval(start,end)
    access_limited = False
    try:
        result = await get_prices(db, symbol, start, end, allow_partial_cache=True)
    except ProviderAccessError:
        if (end - start).days < 365:
            raise
        result = await get_prices(db,symbol,end - timedelta(days=364),end)
        access_limited = True
        result = {**result, 'coverage': {**result['coverage'], 'requested_start': start, 'partial': True},
                  'warning': 'O fornecedor limitou o acesso ao intervalo alargado. Mostra-se o intervalo anual disponível.'}
    previous = listing_history(db).previous.get(symbol)
    coverage = describe_price_coverage(result['coverage'], access_limited=access_limited,
                                       ticker_since=previous.effective if previous else None)
    return {**result, 'coverage': coverage, 'ranges': price_ranges(result, end)}


@router.get('/api/v1/instruments/{symbol}/prices.csv', response_class=Response, responses=CSV_RESPONSE)
async def export_prices(symbol: str, start: date, end: date, basis: Literal['raw', 'adjusted'] = 'raw',
                        db: DBSession = Depends(db_session)):
    listing = instrument(db, symbol)
    result = await prices(symbol, start, end, db)
    if not result['data']:
        raise HTTPException(422, 'Sem fechos para exportar neste intervalo.')
    csv = price_series_csv(result['data'], currency=listing.currency, source=result['source'],
                           basis=basis, stale=result['stale'])
    return Response(csv, media_type='text/csv', headers={'Content-Disposition': f'attachment; filename="atlas-fechos-{basis}.csv"',
                                                       'Cache-Control': 'no-store'})


@router.get('/api/v1/instruments/{symbol}/chart-events')
async def instrument_chart_events(symbol: str, start: date, end: date, db: DBSession = Depends(db_session)):
    instrument(db, symbol)
    interval(start, end)
    timeline = listing_history(db)
    root = timeline.root(symbol)
    events = [{'type': 'ticker_change', 'date': row.effective, 'old_symbol': row.old_symbol,
               'new_symbol': row.new_symbol, 'source': row.source, 'checked_at': row.checked_at}
              for row in timeline.next.values() if timeline.root(row.old_symbol) == root
              and start <= row.effective <= end]
    warning = None
    stale = False
    splits_checked_at = None
    try:
        result = await cached(db, f'splits:v2:{symbol}:{start}:{end}',
                              lambda: provider.splits(symbol, start.isoformat(), end.isoformat()), 86400)
        stale = result['stale']
        splits_checked_at = result['fetched_at']
        events.extend({**row, 'type': 'split', 'source': result['source']} for row in result['data'])
    except ProviderError as error:
        warning = str(error)
    return {'data': sorted(events, key=lambda row: (str(row['date']), row['type'])), 'warning': warning,
            'stale': stale, 'splits_checked_at': splits_checked_at}


@router.get('/api/v1/instruments/{symbol}/benchmark')
async def benchmark(symbol: str, start: date, end: date, currency: DailyCurrency = 'USD',
                    db: DBSession = Depends(db_session)):
    listing = instrument(db, symbol)
    interval(start, end)
    if currency != listing.currency and frozenset((currency, listing.currency)) not in FxLookup.pairs:
        raise IncompleteData(f'Sem conversão de {listing.currency} para {currency}.')
    result = await prices(symbol, start, end, db)
    rates, fx_sources = {}, []
    if result['data'] and currency != listing.currency:
        available_from = date.fromisoformat(result['data'][0]['date'])
        rates, fx_sources = await daily_fx(db, {listing.currency}, currency, available_from, end)
    rows, missing_fx = benchmark_values(result['data'], listing.currency, currency, rates)
    return {'data': rows, 'source': valuation_source(fx_sources), 'currency': currency, 'origin_currency': listing.currency,
            'basis': 'eod_adjusted_close', 'dividend_policy': 'provider_adjusted_close',
            'period': evaluation_period(start, end, rows), 'warning': result.get('warning'),
            'missing_fx': missing_fx, 'stale': result['stale'] or any(item['stale'] for item in fx_sources)}


@router.get('/api/v1/instruments/{symbol}/quote')
async def quote_snapshot(symbol: str, db: DBSession = Depends(db_session)):
    item = instrument(db, symbol)
    result = await recorded_quote(db, symbol)
    observed = datetime.fromisoformat(result['data'][0]['as_of']) if result['data'] else None
    return {**result, 'currency': item.currency, 'delay': 'Ações: cerca de 15–20 minutos; FX: cerca de 1 minuto.',
            'session': market_session(symbol, datetime.now(timezone.utc), observed)}


@router.get('/api/v1/instruments/{symbol}/intraday')
async def intraday_prices(symbol: str, db: DBSession = Depends(db_session)):
    from datetime import datetime, timezone
    item = instrument(db, symbol)
    end = int(datetime.now(timezone.utc).timestamp())
    start = end - 7 * 86400
    result = await get_intraday(db, symbol, start, end)
    first = datetime.fromtimestamp(start, timezone.utc).isoformat()
    last = datetime.fromtimestamp(end, timezone.utc).isoformat()
    rows = [row for row in result['data'] if first <= row['date'] <= last]
    observed = rows[-1]['date'] if rows else None
    sampled = bool(result.get('sampled'))
    delay = ('Observações recolhidas enquanto a app está em uso.' if sampled else
             'Barras de um minuto. Disponibilidade sujeita ao plano e à bolsa.' if result['source'] == 'Twelve Data' else
             'A EODHD pode finalizar as barras horas após o fim da sessão alargada.')
    return {**result, 'data': rows, 'currency': item.currency, 'exchange': item.exchange,
            'interval': None if sampled else '1m', 'delay': delay,
            'coverage': {'first': rows[0]['date'] if rows else None, 'last': observed, 'points': len(rows),
                         'age_seconds': end - int(datetime.fromisoformat(observed).timestamp()) if observed else None}}


@router.get('/api/v1/watchlist')
def watchlist(db:DBSession=Depends(db_session)):
    return list(db.scalars(select(Instrument).join(Watch,Watch.instrument_id==Instrument.id)))


@router.put('/api/v1/watchlist/{symbol}',status_code=204)
def watch(symbol:str,db:DBSession=Depends(db_session)):
    instrument(db,symbol)
    db.merge(Watch(instrument_id=symbol)); db.commit()


@router.delete('/api/v1/watchlist/{symbol}',status_code=204)
def unwatch(symbol:str,db:DBSession=Depends(db_session)):
    row=db.get(Watch,symbol)
    if row:
        db.delete(row); db.commit()
