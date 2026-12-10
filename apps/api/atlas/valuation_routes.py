from fastapi import APIRouter
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session as DBSession
from typing import Literal
from .report_contracts import ContributionReport, CoverageReport, HistoryReport, HoldingValuation, PositionValue, SavedValuationReport
from .allocation_detail import allocation_cost_profile, contribution_report, exposure_by_account, weight_history
from .db import DividendPayment, EtfSnapshot, Instrument, Portfolio, SavedPortfolioValuation, Transaction
from .dependencies import db_session, instrument, interval, portfolio
from .dividend_payment_routes import active_dividend_payments
from .ecb_fx import SOURCE as ECB_SOURCE
from .engine import FxLookup, IncompleteData, end_of_day_twr_series, history, valuation_components
from .etf_research import holdings_weights
from .gains import open_purchase_lots, realized_sales
from .intraday import SAMPLED_MAX_AGE, portfolio_minutes
from .ledger_queries import listing_history, valuation_trades
from .market_services import (
    DailyCurrency,
    archive_etf_profile,
    daily_fx,
    get_intraday,
    get_prices,
    provider,
    split_schedule,
)
from .market_sessions import valuation_cutoff
from .position_checkpoints import PositionCheckpoints
from .valuation_recovery import recover_valuation
from .provider import ProviderError, cached


router = APIRouter(tags=['Valuation'])


position_checkpoints = PositionCheckpoints()


@router.get('/api/v1/portfolios/{pid}/positions', response_model=dict[str, PositionValue])
async def get_positions(pid:str,as_of:date=Query(default_factory=date.today),db:DBSession=Depends(db_session)):
    portfolio(pid, db)
    if as_of > date.today():
        raise HTTPException(422, 'A data de avaliação não pode ser futura.')
    ledger = valuation_trades(db, pid)
    holdings = position_checkpoints.positions(ledger, as_of, splits=await split_schedule(db, ledger, as_of))
    for position in holdings.values():
        quantity = position['quantity']
        position['average_cost'] = position['cost'] / quantity if quantity else None
    return jsonable_encoder(listing_history(db).on_date(holdings, as_of), custom_encoder={Decimal:str})


@router.get('/api/v1/portfolios/{pid}/realized-sales')
async def portfolio_realized_sales(pid: str, start: date | None = None, end: date = Query(default_factory=date.today),
                                   db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    if end > date.today() or (start and start > end):
        raise HTTPException(422, 'Selecione um intervalo válido até à data de hoje.')
    ledger = valuation_trades(db, pid)
    try:
        rows = realized_sales(ledger, start, end, splits=await split_schedule(db, ledger, end))
    except ValueError as error:
        raise IncompleteData(str(error)) from error
    return jsonable_encoder({'data': rows, 'method': 'weighted_average_cost'}, custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/open-lots')
async def portfolio_open_lots(pid: str, as_of: date = Query(default_factory=date.today), db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    if as_of > date.today():
        raise HTTPException(422, 'A data de avaliação não pode ser futura.')
    timeline = listing_history(db)
    ledger = valuation_trades(db, pid)
    try:
        rows = open_purchase_lots(ledger, as_of, splits=await split_schedule(db, ledger, as_of))
    except ValueError as error:
        raise IncompleteData(str(error)) from error
    for row in rows:
        row['instrument_id'] = timeline.active(row['instrument_id'], as_of)
    return jsonable_encoder({'data': rows, 'as_of': as_of, 'method': 'proportional_weighted_average_cost'},
                            custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/allocation-profiles')
async def allocation_profiles(pid: str, as_of: date = Query(default_factory=date.today), db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    today = date.today()
    if as_of > today:
        raise HTTPException(422, 'A data de avaliação não pode ser futura.')
    ledger = valuation_trades(db, pid)
    holdings = listing_history(db).on_date(
        position_checkpoints.positions(ledger, as_of, splits=await split_schedule(db, ledger, as_of)), as_of)
    profiles, unavailable, stale = {}, [], []
    for symbol, position in holdings.items():
        if not position['quantity']:
            continue
        if as_of < today:
            record = db.scalar(select(EtfSnapshot).where(EtfSnapshot.instrument_id == symbol,
                EtfSnapshot.observed_on <= as_of).order_by(EtfSnapshot.observed_on.desc()).limit(1))
            if record:
                profiles[symbol] = {**record.profile, 'observed_on': record.observed_on.isoformat(),
                                    'fetched_at': record.fetched_at.isoformat()}
            else:
                unavailable.append(symbol)
            continue
        try:
            result = await cached(db, 'allocation-profile:v3:' + symbol,
                                  lambda: provider.allocation_profile(symbol), 86400)
        except ProviderError:
            unavailable.append(symbol)
            continue
        profiles[symbol] = {**result['data'], 'fetched_at': result['fetched_at']}
        if result['stale']:
            stale.append(symbol)
        else:
            observed_on = archive_etf_profile(db, symbol, result)
            if observed_on:
                profiles[symbol]['observed_on'] = observed_on
    for _ in range(2):
        constituents = {row['ticker'] for profile in profiles.values() for row in profile.get('holdings', [])} - profiles.keys()
        if not constituents:
            break
        snapshots = db.scalars(select(EtfSnapshot).where(EtfSnapshot.instrument_id.in_(constituents),
            EtfSnapshot.observed_on <= as_of).distinct(EtfSnapshot.instrument_id)
            .order_by(EtfSnapshot.instrument_id, EtfSnapshot.observed_on.desc()))
        nested = {record.instrument_id: {**record.profile, 'observed_on': record.observed_on.isoformat(),
                  'fetched_at': record.fetched_at.isoformat()} for record in snapshots}
        if not nested:
            break
        profiles.update(nested)
    for profile in profiles.values():
        if holdings_weights(profile.get('holdings', [])) is None:
            profile.update(holdings=[], breakdown={}, inconsistent=True)
    candidate_listings = set(holdings) | {row['ticker'] for profile in profiles.values() for row in profile.get('holdings', [])}
    metadata = list(db.scalars(select(Instrument).where(Instrument.id.in_(candidate_listings))))
    identities = {row.id: row.isin for row in metadata if row.isin}
    listings = {row.id: {'currency': row.currency, 'exchange': row.exchange, 'kind': row.instrument_type} for row in metadata}
    return {'profiles': profiles, 'unavailable': unavailable, 'stale': stale, 'source': 'EODHD', 'as_of': as_of,
            'identities': identities, 'listings': listings}


def valuation_source(metadata):
    return 'EODHD + ' + ECB_SOURCE if any(item['source'] == ECB_SOURCE for item in metadata) else 'EODHD'


async def valuation_inputs(db, ledger, start, end, currency, timeline, *, allow_unavailable=False, additional_currencies=()):
    prices={}
    needs_splits = False
    metadata=[]
    for symbol in {t.instrument_id for t in ledger if t.date<=end}:
        prices[symbol] = []
        for listing, first, through in timeline.segments(symbol, start - timedelta(days=4), end):
            try:
                result = await get_prices(db, listing, first, through)
            except ProviderError as error:
                if not allow_unavailable:
                    raise type(error)(f'{listing}: {error}') from error
                continue
            if any(abs(Decimal(str(b['close'])) - Decimal(str(b['adjusted_close']))) > Decimal('.0001') for b in result['data']):
                needs_splits = True
            prices[symbol].extend(result['data'])
            metadata.append({'instrument': listing, **{k:v for k,v in result.items() if k!='data'}})
    currencies = {trade.currency for trade in ledger if trade.date <= end} | set(additional_currencies)
    fx = {}
    try:
        fx, fx_sources = await daily_fx(db, currencies, currency, start - timedelta(days=4), end)
        metadata.extend(fx_sources)
    except (ProviderError, IncompleteData):
        if not allow_unavailable:
            raise
    splits = await split_schedule(db, ledger, end, require_provider=needs_splits)
    return prices, fx, metadata, splits


def evaluation_period(start, end, rows):
    return {'requested_start': start, 'requested_end': end,
            'covered_start': rows[0]['date'] if rows else None, 'covered_end': rows[-1]['date'] if rows else None}


def expected_valuation_gaps(metadata, timeline):
    missing = defaultdict(set)
    for series in metadata:
        missing[timeline.root(series['instrument'])].update(series.get('coverage', {}).get('missing_sessions', []))
    return missing


@router.get('/api/v1/portfolios/{pid}/instruments/{symbol}/position')
async def instrument_position(pid: str, symbol: str, currency: DailyCurrency = 'USD', db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    listing = instrument(db, symbol)
    end = date.today()
    timeline = listing_history(db)
    root = timeline.root(symbol)
    active = instrument(db, timeline.active(root, end))
    ledger = [trade for trade in valuation_trades(db, pid) if trade.instrument_id == root and trade.date <= end]
    prices, fx, metadata, splits = await valuation_inputs(db, ledger, end, end, currency, timeline,
                                                          allow_unavailable=True) if ledger else ({}, {}, [], {})
    position = position_checkpoints.positions(ledger, end, splits=splits).get(root)
    sales = realized_sales(ledger, None, end, splits=splits)
    gains = defaultdict(Decimal)
    for sale in sales:
        gains[sale['currency']] += sale['gain']

    descendants = [root, *(alias for alias in timeline.previous if timeline.root(alias) == root)]
    payments = active_dividend_payments().where(DividendPayment.instrument_id.in_(descendants), DividendPayment.payment_date <= end)
    if pid != 'aggregated':
        payments = payments.where(DividendPayment.portfolio_id == pid)
    dividends = defaultdict(Decimal)
    for unit, received in db.execute(payments.with_only_columns(DividendPayment.currency, DividendPayment.received_amount)):
        dividends[unit] += received
    trades = select(Transaction).where(Transaction.voided_at.is_(None), Transaction.instrument_id.in_(descendants),
                                       Transaction.date <= end)
    if pid != 'aggregated':
        trades = trades.where(Transaction.portfolio_id == pid)
    recent = db.scalars(trades.order_by(Transaction.date.desc(), Transaction.id.desc()).limit(10))
    # Native-currency valuation remains available when the presentation FX rate is missing.
    mark = None
    gain = None
    converted = None
    fx_issue = None
    if position and position['quantity']:
        gaps = expected_valuation_gaps(metadata, timeline)
        rows = history(ledger, prices, end, end, position['currency'], include_positions=True, splits=splits,
                       expected_missing=gaps, snapshots=position_checkpoints.snapshots)
        observed = rows[-1].get('position_valuations', {}).get(root) if rows and not rows[-1].get('missing_sessions') else None
        if observed:
            mark = HoldingValuation.model_validate(observed)
            gain = mark.local_value - position['cost']
            if currency != mark.local_currency:
                try:
                    rate = FxLookup(fx).quote(end, mark.local_currency, currency)
                    converted = {'value': rate.convert(mark.local_value, currency), 'currency': currency, 'fx': rate.details()}
                except IncompleteData as error:
                    fx_issue = str(error)
    return jsonable_encoder({'listing': listing.id, 'active_listing': active.id, 'exchange': active.exchange,
        'listing_currency': active.currency, 'instrument_type': active.instrument_type, 'as_of': end,
        'position': position, 'valuation': mark, 'valuation_source': valuation_source(metadata) if mark else None,
        'valuation_stale': any(row.get('stale') for row in metadata), 'unrealized': gain, 'converted': converted,
        'requested_currency': currency, 'fx_issue': fx_issue, 'realized': gains, 'dividends': dividends,
        'sale_method': 'weighted_average_cost', 'transactions': [{'id': row.id, 'date': row.date, 'instrument': row.instrument_id,
            'side': row.side, 'quantity': row.quantity, 'price': row.price, 'currency': row.currency} for row in recent]},
        custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/instruments/{symbol}/allocation-detail')
async def position_allocation_detail(pid: str, symbol: str, start: date, end: date,
                                     currency: DailyCurrency = 'USD', db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    instrument(db, symbol)
    interval(start, end)
    if (end - start).days > 366:
        raise HTTPException(422, 'Selecione até 367 dias para consultar o histórico de pesos.')
    timeline = listing_history(db)
    root = timeline.root(symbol)
    ledger = [trade for trade in valuation_trades(db, pid) if trade.date <= end]
    if not ledger:
        return {'accounts': [], 'weights': [], 'currency': currency, 'source': 'EODHD', 'as_of': end}
    effective_start = max(start, min(trade.date for trade in ledger))
    prices, fx, metadata, splits = await valuation_inputs(db, ledger, effective_start, end, currency, timeline,
                                                          allow_unavailable=True)
    gaps = expected_valuation_gaps(metadata, timeline)
    rows = history(ledger, prices, effective_start, end, currency, fx, include_positions=True, splits=splits, coverage={},
                   expected_missing=gaps, tracked_symbol=root,
                   snapshots=position_checkpoints.snapshots)
    components = valuation_components(ledger, prices, effective_start, end, currency, fx, splits=splits,
                                      include_positions=True, expected_missing=gaps, snapshots=position_checkpoints.snapshots)
    accounts = []
    if pid == 'aggregated':
        last = rows[-1] if rows and rows[-1]['date'] == end.isoformat() else {}
        valuation = None if last.get('missing_sessions') else last.get('position_valuations', {}).get(root)
        accounts = exposure_by_account([trade for trade in ledger if trade.instrument_id == root], root, end, splits,
                                       valuation, currency)
        names = dict(db.execute(select(Portfolio.id, Portfolio.name)).all())
        for item in accounts:
            item['name'] = names.get(item['account'], item['account'])
    return jsonable_encoder({'accounts': accounts, 'weights': weight_history(rows, effective_start, end,
                             components=components, symbol=root),
                             'currency': currency, 'source': valuation_source(metadata), 'as_of': end,
                             'stale': any(series.get('stale') for series in metadata)}, custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/history', response_model=HistoryReport, response_model_exclude_unset=True)
async def get_history(pid: str, start: date | None = None, end: date = Query(default_factory=date.today),
                      currency: DailyCurrency = 'USD', db: DBSession = Depends(db_session),
                      *, include_components: bool = False):
    portfolio(pid, db)
    calculated_at = datetime.now(timezone.utc)
    ledger = valuation_trades(db, pid)
    inception = min((trade.date for trade in ledger), default=end)
    if start is None:
        oldest = date.fromordinal(max(1, end.toordinal() - 3660))
        start = max(oldest, min(inception, end))
    interval(start, end)
    requested_start = start
    if not ledger or end < inception:
        return {'data': [], 'source': 'EODHD', 'series': [], 'period': evaluation_period(requested_start, end, [])}
    start = max(start, inception)
    timeline = listing_history(db)
    prices, fx, metadata, splits = await valuation_inputs(db, ledger, start, end, currency, timeline)
    expected_missing = expected_valuation_gaps(metadata, timeline)
    data = history(ledger, prices, start, end, currency, fx, include_positions=True, splits=splits,
                   expected_missing=expected_missing, snapshots=position_checkpoints.snapshots)
    snapshot = timeline.on_date(data[-1].pop('positions'), end) if data else {}
    breakdown = timeline.on_date(data[-1].pop('position_valuations'), end) if data else {}
    open_gain = None
    open_return = None
    if breakdown and not data[-1].get('missing_sessions'):
        holdings = timeline.on_date(position_checkpoints.positions(ledger, end, splits=splits), end)
        rates = FxLookup(fx)
        open_gain = Decimal(0)
        open_cost = Decimal(0)
        for symbol, mark in breakdown.items():
            native_currency = mark['local_currency']
            cost = holdings[symbol]['cost']
            gain = Decimal(mark['local_value']) - cost
            if native_currency != currency:
                quote = rates.quote(end, native_currency, currency)
                gain, cost = quote.convert(gain, currency), quote.convert(cost, currency)
            open_gain += gain
            open_cost += cost
        if open_cost > 0:
            open_return = open_gain / open_cost
    for symbol, position in breakdown.items():
        observed_on = date.fromisoformat(position['price_date'])
        observed_listing = timeline.active(timeline.root(symbol), observed_on)
        position['market_cutoff'] = valuation_cutoff(observed_listing, observed_on)
    twr_series = end_of_day_twr_series(data, ledger, currency, fx)
    twr = Decimal(twr_series[-1]['factor']) - 1 if twr_series else None
    components = {}
    if include_components:
        components['valuation_components'] = valuation_components(
            ledger, prices, start, end, currency, fx, splits=splits, snapshots=position_checkpoints.snapshots)
    source = valuation_source(metadata)
    if end == date.today() and data and not any(series.get('stale') for series in metadata):
        complete = next((row for row in reversed(data) if not row.get('missing_sessions')), None)
        if complete:
            statement = insert(SavedPortfolioValuation).values(portfolio_key=pid, currency=currency,
                as_of=date.fromisoformat(complete['date']), value=Decimal(complete['value']), source=source,
                calculated_at=calculated_at)
            saved = statement.excluded
            db.execute(statement.on_conflict_do_update(
                index_elements=[SavedPortfolioValuation.portfolio_key, SavedPortfolioValuation.currency],
                set_={'as_of': saved.as_of, 'value': saved.value, 'source': saved.source,
                      'calculated_at': saved.calculated_at},
                where=(saved.as_of > SavedPortfolioValuation.as_of) |
                      ((saved.as_of == SavedPortfolioValuation.as_of) &
                       (saved.calculated_at > SavedPortfolioValuation.calculated_at))))
            db.commit()
    return {'data':data,'positions':snapshot,'position_valuations':breakdown,'open_position_gain':open_gain,
            'open_position_return':open_return,
            'end_of_day_twr':str(twr) if twr is not None else None,
            'end_of_day_twr_series':twr_series,
            'source':source,'series':metadata, 'period': evaluation_period(requested_start, end, data), **components,
            'policy':'Fechos brutos, quantidades ajustadas por splits confirmados e forward-fill até quatro dias sem atravessar splits.'}


@router.get('/api/v1/portfolios/{pid}/recovered-valuation')
async def recovered_valuation(pid: str, currency: DailyCurrency = 'USD', db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    return await recover_valuation(db, pid, currency)


@router.get('/api/v1/portfolios/{pid}/saved-valuation', response_model=SavedValuationReport | None)
def saved_valuation(pid: str, currency: DailyCurrency = 'USD', db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    return db.get(SavedPortfolioValuation, (pid, currency))


@router.get('/api/v1/portfolios/{pid}/allocation-costs')
async def allocation_costs(pid: str, as_of: date = Query(default_factory=date.today), currency: DailyCurrency = 'USD',
                           db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    if as_of > date.today():
        raise HTTPException(422, 'A data de avaliação não pode ser futura.')
    fee_currency = func.coalesce(Transaction.fee_currency, Transaction.currency)
    fees = select(fee_currency, func.sum(Transaction.fees)).where(Transaction.voided_at.is_(None),
                                                                  Transaction.date <= as_of, Transaction.fees != 0)
    if pid != 'aggregated':
        fees = fees.where(Transaction.portfolio_id == pid)
    commissions = dict(db.execute(fees.group_by(fee_currency)).all())

    timeline = listing_history(db)
    ledger = [trade for trade in valuation_trades(db, pid) if trade.date <= as_of]
    profiles = {'profiles': {}, 'listings': {}, 'stale': []}
    metadata, values = [], {}
    coverage = 'empty'
    if ledger:
        prices, fx, metadata, splits = await valuation_inputs(db, ledger, as_of, as_of, currency, timeline,
                                                              allow_unavailable=True)
        rows = history(ledger, prices, as_of, as_of, currency, fx, splits=splits, include_positions=True, coverage={},
                       expected_missing=expected_valuation_gaps(metadata, timeline), snapshots=position_checkpoints.snapshots)
        if rows and not rows[-1].get('missing_sessions'):
            values = timeline.on_date(rows[-1]['position_valuations'], as_of)
            if values:
                coverage = 'carried' if rows[-1]['forward_filled'] else 'complete'
                profiles = await allocation_profiles(pid, as_of, db)
        else:
            coverage = 'missing'
    return jsonable_encoder({**allocation_cost_profile(values, profiles, as_of), 'as_of': as_of,
                             'commissions': commissions, 'currency': currency, 'coverage': coverage,
                             'source': valuation_source(metadata), 'stale': any(item.get('stale') for item in metadata)},
                            custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/allocation-contributions', response_model=ContributionReport)
async def allocation_contributions(pid: str, start: date, end: date, currency: DailyCurrency = 'USD',
                                   db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    if (end - start).days > 366:
        raise HTTPException(422, 'Selecione até 367 dias para consultar as contribuições.')
    timeline = listing_history(db)
    ledger = [trade for trade in valuation_trades(db, pid) if trade.date <= end]
    prices, fx, metadata, splits = await valuation_inputs(db, ledger, start, end, currency, timeline,
                                                          allow_unavailable=True)
    gaps = expected_valuation_gaps(metadata, timeline)
    series = history(ledger, prices, start, end, currency, fx, splits=splits, coverage={}, expected_missing=gaps,
                     snapshots=position_checkpoints.snapshots)
    boundaries = {row['date']: row['value'] for row in series if not row.get('missing_sessions')}

    def balance(day):
        return '0' if not ledger or day < min(trade.date for trade in ledger) else boundaries.get(day.isoformat())

    daily = valuation_components(ledger, prices, start, end, currency, fx, splits=splits,
                                 include_positions=True, expected_missing=gaps, snapshots=position_checkpoints.snapshots)
    query = active_dividend_payments().where(DividendPayment.payment_date > start, DividendPayment.payment_date <= end)
    if pid != 'aggregated':
        query = query.where(DividendPayment.portfolio_id == pid)
    payments = list(db.scalars(query))
    foreign_payments = {row.currency for row in payments if frozenset((row.currency, currency)) in FxLookup.pairs}
    if foreign_payments - {row.currency for row in ledger}:
        try:
            extra_fx, references = await daily_fx(db, foreign_payments, currency, start - timedelta(days=4), end)
            fx = {**extra_fx, **fx}
            metadata.extend(references)
        except ProviderError:
            pass
    report = contribution_report(daily, payments, currency, fx, opening=balance(start), closing=balance(end),
                                 canonical=timeline.root)
    report['assets'] = timeline.on_date(report['assets'], end)
    return jsonable_encoder({**report, 'from': start, 'through': end, 'currency': currency, 'source': valuation_source(metadata),
                             'stale': any(row.get('stale') for row in metadata)}, custom_encoder={Decimal: str})


@router.get('/api/v1/portfolios/{pid}/valuation-coverage', response_model=CoverageReport, response_model_exclude_unset=True)
async def valuation_coverage(pid: str, currency: DailyCurrency = 'USD', db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    end = date.today()
    ledger = valuation_trades(db, pid)
    if not ledger or end < min(trade.date for trade in ledger):
        return {'as_of': end, 'last_complete': None, 'missing': [], 'fx_error': None, 'source': 'EODHD'}
    start = max(end - timedelta(days=3660), min(trade.date for trade in ledger))
    timeline = listing_history(db)
    prices, fx, metadata, splits = await valuation_inputs(db, ledger, start, end, currency, timeline, allow_unavailable=True)
    coverage = {}
    history(ledger, prices, start, end, currency, fx, splits=splits, coverage=coverage,
            snapshots=position_checkpoints.snapshots)
    previous = coverage.get('last_complete')
    prior_total = Decimal(previous['value']) if previous else Decimal(0)
    prior_positions = previous['positions'] if previous else {}
    missing = []
    for symbol, reason in sorted(coverage.get('missing_prices', {}).items()):
        weight = Decimal(prior_positions[symbol]) / prior_total if symbol in prior_positions and prior_total > 0 else None
        missing.append({'instrument': timeline.active(symbol, end), 'reason': reason,
                        'last_known_weight': format(weight, 'f') if weight is not None else None})
    return {'as_of': end, 'last_complete': previous['date'] if previous else None, 'missing': missing,
            'fx_error': coverage.get('fx_error'), 'source': valuation_source(metadata), 'stale': any(row.get('stale') for row in metadata)}


@router.get('/api/v1/portfolios/{pid}/intraday')
async def portfolio_intraday(pid: str, currency: Literal['USD', 'EUR'] = 'USD',
                            db: DBSession = Depends(db_session)):
    from datetime import datetime, timezone
    portfolio(pid, db)
    ledger = valuation_trades(db, pid)
    end = int(datetime.now(timezone.utc).timestamp())
    start = end - 7 * 86400
    cutoff = date.today() - timedelta(days=7)
    relevant = [trade for trade in ledger if trade.date <= date.today()]
    splits = await split_schedule(db, relevant, date.today())
    holdings = position_checkpoints.positions(relevant, cutoff, splits=splits)
    symbols = {symbol for symbol, position in holdings.items() if position['quantity']}
    symbols.update(trade.instrument_id for trade in relevant if trade.date >= cutoff)
    data, metadata = {}, []
    timeline = listing_history(db)
    for symbol in sorted(symbols):
        data[symbol] = []
        for listing, first, through in timeline.segments(symbol, cutoff, date.today()):
            result = await get_intraday(db, listing, start, end)
            data[symbol].extend(row for row in result['data'] if first.isoformat() <= row['date'][:10] <= through.isoformat())
            metadata.append({'instrument': listing, 'source': result['source'], 'sampled': result.get('sampled', False),
                             'stale': result['stale'], 'fetched_at': result['fetched_at']})
    fx = None
    if any(trade.currency != currency for trade in relevant):
        result = await get_intraday(db, 'EURUSD.FOREX', start, end)
        fx = result['data']
        metadata.append({'instrument': 'EURUSD.FOREX', 'source': result['source'], 'sampled': result.get('sampled', False),
                         'stale': result['stale'], 'fetched_at': result['fetched_at']})
    sampled = any(item['sampled'] for item in metadata)
    rows, skipped = portfolio_minutes(relevant, data, currency, fx, splits=splits, sampled=sampled)
    source = ' / '.join(sorted({item['source'] for item in metadata}))
    max_age_minutes = int(SAMPLED_MAX_AGE.total_seconds() // 60)
    alignment = (f'Usam-se as últimas observações de cada ativo e do câmbio, com até {max_age_minutes} minutos de diferença no mesmo dia UTC.'
                 if sampled else 'Barras do mesmo minuto para todos os ativos e para o câmbio.')
    return {'data': rows, 'source': source, 'currency': currency, 'series': metadata,
            'skipped_minutes': skipped, 'sampled': sampled,
            'policy': f'{alignment} Movimentos com hora entram após a execução. Dias com operações sem hora são excluídos.'}
