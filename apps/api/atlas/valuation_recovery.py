"""Reprice open quantities from dated observations without calling the primary provider."""
import asyncio
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import select

from .db import Cache, Instrument
from .ecb_fx import SOURCE as ECB_SOURCE
from .engine import FxLookup, IncompleteData, positions
from .ledger_queries import listing_history, valuation_trades
from .market_prices import optional_decimal
from .market_services import ecb_fx, saved_close_window
from .provider import ProviderError


def saved_splits(db, timeline, symbol, first, end):
    events = {}
    verified = True
    if first >= end:
        return [], True
    for listing, start, through in timeline.segments(symbol, first + timedelta(days=1), end):
        prefix = 'splits:v2:' + listing + ':'
        records = db.scalars(select(Cache).where(Cache.key.startswith(prefix, autoescape=True))
                             .order_by(Cache.fetched_at.desc()).limit(12))
        covered = False
        for record in records:
            if record.payload.get('source') != 'EODHD':
                continue
            left, right = map(date.fromisoformat, record.key[len(prefix):].split(':'))
            if right < start or left > through:
                continue
            for event in record.payload['data']:
                day = date.fromisoformat(event['date'])
                if start <= day <= through and left <= day <= right:
                    new, old = Decimal(event['new']), Decimal(event['old'])
                    if not (new.is_finite() and old.is_finite() and new > 0 and old > 0):
                        raise ValueError('Split inválido')
                    events.setdefault(day, new / old)
            if left <= start and right >= through:
                covered = True
                break
        verified &= covered
    return sorted(events.items()), verified


def saved_mark(db, listing, unit, start, now):
    instrument = db.get(Instrument, listing)
    if instrument is None or instrument.currency != unit:
        return None
    marks = []
    closing = saved_close_window(db, listing, start, now.date(), unit, allow_partial=True)
    if closing:
        meta, rows, dates, _ = closing
        marks.append((dates[-1], True, '', Decimal(rows[-1]['close']), meta['source']))
    keys = ['quote:' + listing, 'intraday:1m:' + listing, 'twelve:intraday:1m:' + listing]
    for record in db.scalars(select(Cache).where(Cache.key.in_(keys))):
        if record.payload.get('source') not in ('EODHD', 'Twelve Data'):
            continue
        for row in reversed(record.payload.get('data', [])):
            try:
                stamp = datetime.fromisoformat(row.get('as_of') or row['date'])
                price = optional_decimal(row.get('price', row.get('close')))
                if not stamp.tzinfo or price is None or price <= 0 or stamp > now:
                    continue
                stamp = stamp.astimezone(timezone.utc)
                if stamp.date() >= start and row.get('currency', unit) == unit:
                    marks.append((stamp.date(), False, stamp.isoformat(), price, record.payload['source']))
                    break
            except (KeyError, TypeError, ValueError, AttributeError):
                continue
    return max(marks, default=None)


async def recover_valuation(db, pid, currency):
    now = datetime.now(timezone.utc)
    today = now.date()
    timeline = listing_history(db)
    grouped = defaultdict(list)
    for trade in valuation_trades(db, pid):
        if trade.date <= today:
            grouped[trade.instrument_id].append(trade)
    missing, candidates, unverified = [], [], []
    for symbol, trades in sorted(grouped.items()):
        listing = timeline.active(symbol, today)
        try:
            events, verified = saved_splits(db, timeline, symbol, min(t.date for t in trades), today)
            holding = positions(trades, today, splits={symbol: events})[symbol]
        except (ValueError, ArithmeticError, TypeError, KeyError):
            missing.append({'instrument': listing, 'reason': 'Quantidade ou desdobramento por confirmar.'})
            continue
        if not holding['quantity']:
            continue
        if not verified:
            unverified.append(listing)
        earliest = max(max(t.date for t in trades), today - timedelta(days=90))
        if events:
            earliest = max(earliest, events[-1][0])
        if listing in timeline.previous:
            earliest = max(earliest, timeline.previous[listing].effective)
        mark = saved_mark(db, listing, holding['currency'], earliest, now)
        if mark is None:
            missing.append({'instrument': listing, 'reason': 'Sem preço guardado após o último movimento.'})
            continue
        candidates.append((listing, holding, mark))

    day = max((mark[0] for _, _, mark in candidates), default=today)
    start = day - timedelta(days=4)
    pairs = {frozenset((holding['currency'], currency)) for _, holding, mark in candidates
             if mark[0] >= start} & FxLookup.pairs.keys()
    rates = {}
    fx_source = ECB_SOURCE
    if pairs:
        try:
            async with asyncio.timeout(5):
                rates, _ = await ecb_fx(db, pairs, start, day)
        except (ProviderError, TimeoutError):
            pass
        if not rates.get('EURUSD') and frozenset(('EUR', 'USD')) in pairs:
            saved = saved_close_window(db, 'EURUSD.FOREX', start, day, 'USD', allow_partial=True)
            if saved:
                rates['EURUSD'] = saved[1]
                fx_source = saved[0]['source']

    fx = FxLookup(rates)
    rows = []
    total = Decimal(0)
    for listing, holding, (observed, is_close, stamp, price, source) in candidates:
        if observed < start:
            missing.append({'instrument': listing, 'reason': 'Preço fora da janela de quatro dias.'})
            continue
        amount = price * holding['quantity']
        conversion = None
        if holding['currency'] != currency:
            try:
                quote = fx.quote(day, holding['currency'], currency)
            except IncompleteData:
                missing.append({'instrument': listing, 'reason': 'Sem câmbio datado para esta moeda.'})
                continue
            amount = quote.convert(amount, currency)
            conversion = {**quote.details(), 'source': fx_source if quote.pair == 'EURUSD' else ECB_SOURCE}
        total += amount
        rows.append({'instrument': listing, 'quantity': str(holding['quantity']), 'price': str(price),
                     'price_date': observed.isoformat(), 'quote_at': stamp or None, 'local_currency': holding['currency'],
                     'value': str(amount), 'source': source, 'basis': 'close' if is_close else 'quote', 'fx': conversion})
    return {'value': str(total) if rows else None, 'currency': currency, 'as_of': day.isoformat() if rows else None,
            'partial': bool(missing), 'positions': rows, 'missing': missing, 'unverified_splits': unverified}
