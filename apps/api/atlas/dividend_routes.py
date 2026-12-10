from fastapi import APIRouter
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import AwareDatetime, BaseModel, Field
from sqlalchemy.orm import Session as DBSession
from .report_contracts import DividendProjectionReport
from .db import DividendLink, DividendPayment, Instrument
from .dependencies import db_session, instrument, interval, lock_transaction_account, portfolio
from .dividend_metrics import personal_dividend_metrics
from .dividend_notices import ISSUER_DIVIDEND_NOTICES, projection_notice
from .dividend_revisions import recent_dividend_revisions
from .dividend_payment_routes import (
    active_dividend_payments,
    dividend_match_state,
    explicit_dividend_matches,
    get_dividend_payment,
    revoke_association,
)
from .dividends import (
    candidates_for_payment,
    declared_dividend_cuts,
    distribution_observations,
    distribution_type,
    dividend_events,
    dividend_scenario,
    dividend_totals,
    event_key,
    monthly_dividends,
    reconcile_dividends,
    trailing_projection,
)
from .engine import IncompleteData, positions
from .ledger_queries import listing_history, valuation_trades
from .market_services import provider, split_schedule
from .provider import ProviderError, cached


router = APIRouter(tags=['Dividends'])


@router.get('/api/v1/portfolios/{pid}/dividends')
async def portfolio_dividends(pid: str, start: date, end: date = Query(default_factory=date.today),
                              db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    ledger = valuation_trades(db, pid)
    splits = await split_schedule(db, ledger, end)
    events, unavailable = [], []
    stale = False
    timeline = listing_history(db)
    for symbol in sorted({trade.instrument_id for trade in ledger if trade.date <= end}):
        for listing, first, through in timeline.segments(symbol, start, end):
            try:
                result = await cached(db, f'div-v2:{listing}:{first}:{through}',
                                      lambda: provider.dividends(listing, first.isoformat(), through.isoformat()), 86400)
            except ProviderError:
                unavailable.append(listing)
                continue
            stale |= result['stale']
            for event in dividend_events(ledger, symbol, result['data'], splits=splits):
                events.append({**event, 'instrument': listing, 'event_key': event_key(event), 'source': result['source'],
                               'distribution_type': distribution_type(event.get('period'))})
    if events:
        grouped = defaultdict(list)
        for event in events:
            grouped[timeline.root(event['instrument'])].append(event)
        aliases = {symbol for symbol in {*grouped, *timeline.next, *timeline.previous} if timeline.root(symbol) in grouped}
        first = max(start, date.min + timedelta(days=90)) - timedelta(days=90)
        last_date = max([end, *(date.fromisoformat(row['payment_date']) for row in events if row['payment_date'])])
        last = min(last_date, date.today()) + timedelta(days=90)
        query = active_dividend_payments().where(DividendPayment.instrument_id.in_(aliases),
                                             DividendPayment.payment_date.between(first, min(last, date.today())))
        if pid != 'aggregated':
            query = query.where(DividendPayment.portfolio_id == pid)
        payments = jsonable_encoder(list(db.scalars(query)), custom_encoder={Decimal: str})
        recorded = defaultdict(list)
        for payment in payments:
            recorded[timeline.root(payment['instrument_id'])].append(payment)
        links = explicit_dividend_matches(db, [row['id'] for row in payments])
        events = [row for symbol, records in grouped.items()
                  for row in reconcile_dividends(records, recorded[symbol], links)[0]]
    events.sort(key=lambda event: (event['payment_date'] or event['date'], event['instrument']), reverse=True)
    return {'data': events, 'monthly': monthly_dividends(events), 'source': 'EODHD',
            'unavailable': unavailable, 'stale': stale}


async def listing_dividends(db, timeline, symbol, start, end, *, commit=True, revisions=None):
    all_rows = []
    stale = False
    for listing, first, through in timeline.segments(symbol, start, end):
        result = await cached(db, f'div-v2:{listing}:{first}:{through}',
                              lambda: provider.dividends(listing, first.isoformat(), through.isoformat()), 86400, commit=commit)
        stale |= result['stale']
        if revisions is not None:
            revisions.extend(result.get('revisions', []))
        all_rows.extend({**row, 'distribution_type': distribution_type(row.get('period'))} for row in result['data'])
    return all_rows, stale


class ConfirmDividendLink(BaseModel):
    event_key: str = Field(pattern=r'^[a-f0-9]{64}$')
    reviewer: str = Field(min_length=1, max_length=80, pattern=r'\S')


class RevokeDividendLink(BaseModel):
    event_key: str = Field(pattern=r'^[a-f0-9]{64}$')
    matched_at: AwareDatetime
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')


@router.get('/api/v1/portfolios/{pid}/dividend-reconciliation')
async def dividend_reconciliation(pid: str, start: date, end: date = Query(default_factory=date.today),
                                  db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    query = active_dividend_payments().where(DividendPayment.payment_date.between(start, end))
    if pid != 'aggregated':
        query = query.where(DividendPayment.portfolio_id == pid)
    payments = list(db.scalars(query.order_by(DividendPayment.payment_date.desc(), DividendPayment.id)))
    links, revoked = dividend_match_state(db, [row.id for row in payments])
    plan = listing_history(db)
    unresolved = defaultdict(list)
    rows = []
    for payment in payments:
        encoded = jsonable_encoder(payment, custom_encoder={Decimal: str})
        if payment.id in links:
            rows.append({'payment': encoded, 'link': jsonable_encoder(links[payment.id]), 'state': 'linked'})
        else:
            unresolved[plan.root(payment.instrument_id)].append(encoded)
    ledgers = defaultdict(list)
    if unresolved:
        for trade in valuation_trades(db, pid):
            if trade.instrument_id in unresolved:
                ledgers[trade.instrument_id, trade.portfolio_id].append(trade)
    for symbol, pending in unresolved.items():
        payments_days = [date.fromisoformat(payment['payment_date']) for payment in pending]
        first = min(payments_days) - timedelta(days=90)
        through = min(date.today(), max(payments_days) + timedelta(days=90))
        failure = None
        try:
            events, stale = await listing_dividends(db, plan, symbol, first, through)
        except ProviderError:
            events, stale = [], True
            failure = 'O fornecedor não devolveu os eventos deste ativo.'
        eligibility = {}
        account_ids = {row['portfolio_id'] for row in pending}
        scoped_ledger = [trade for account in account_ids for trade in ledgers[symbol, account]]
        if events and scoped_ledger:
            try:
                splits = await split_schedule(db, scoped_ledger, through)
            except (ProviderError, IncompleteData):
                splits = None
            if splits is not None:
                for account in account_ids:
                    try:
                        quantities = dividend_events(ledgers[symbol, account], symbol, events, splits=splits)
                    except ValueError:
                        continue
                    for event in quantities:
                        eligibility[account, event_key(event)] = {
                            'eligible_quantity': event['quantity'], 'eligible_as_of': event['eligible_as_of'],
                        }
        for encoded in pending:
            candidates = candidates_for_payment(encoded, events)
            for candidate in candidates:
                candidate.update(eligibility.get((encoded['portfolio_id'], candidate['event_key']), {}))
            exact = [event for event in candidates if event['same_date'] and event['same_currency']]
            revocation = revoked.get(encoded['id'])
            if len(exact) != 1 or stale or revocation:
                rows.append({'payment': encoded, 'candidates': candidates, 'state': 'review', 'stale': stale,
                             'revocation': revocation, 'issue': failure or ('Associação desfeita' if revocation else
                             'Eventos ambíguos' if len(exact) > 1 else 'Sem correspondência inequívoca')})
    return jsonable_encoder(sorted(rows, key=lambda row: row['payment']['payment_date'], reverse=True),
                            custom_encoder={Decimal: str})


@router.put('/api/v1/portfolios/{pid}/dividend-reconciliation/{payment_id}')
async def confirm_dividend_link(pid: str, payment_id: str, body: ConfirmDividendLink, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    payment = get_dividend_payment(db, pid, payment_id)
    existing = db.get(DividendLink, payment_id)
    if existing:
        if existing.event_key == body.event_key and existing.reviewer == body.reviewer.strip():
            return existing
        raise HTTPException(409, 'O pagamento já tem uma associação confirmada.')
    plan = listing_history(db)
    first = payment.payment_date - timedelta(days=90)
    through = min(date.today(), payment.payment_date + timedelta(days=90))
    events, stale = await listing_dividends(db, plan, payment.instrument_id, first, through, commit=False)
    matches = [row for row in candidates_for_payment(jsonable_encoder(payment, custom_encoder={Decimal: str}), events)
               if row['event_key'] == body.event_key]
    if stale or len(matches) != 1:
        raise HTTPException(422, 'O evento já não é identificável de forma inequívoca na fonte.')
    row = DividendLink(payment_id=payment_id, event_key=body.event_key, event=matches[0],
                       reviewer=body.reviewer.strip(), matched_at=datetime.now(timezone.utc))
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.post('/api/v1/portfolios/{pid}/dividend-reconciliation/{payment_id}/revoke')
def revoke_dividend_link(pid: str, payment_id: str, body: RevokeDividendLink, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    get_dividend_payment(db, pid, payment_id)
    row = db.get(DividendLink, payment_id)
    if row is None or (row.event_key, row.matched_at) != (body.event_key, body.matched_at):
        raise HTTPException(409, 'A associação mudou. Atualize a fila de reconciliação.')
    entry = revoke_association(db, row, body.reason.strip())
    db.commit()
    db.refresh(entry)
    return entry


@router.get('/api/v1/portfolios/{pid}/dividend-projection', response_model=DividendProjectionReport, response_model_exclude_unset=True)
async def dividend_projection(pid: str, db: DBSession = Depends(db_session),
                              scenario_years: int | None = Query(default=None, ge=1, le=10),
                              growth_percent: Decimal = Query(default=Decimal(0), ge=-100, le=100),
                              reinvestment_yield_percent: Decimal = Query(default=Decimal(0), ge=0, le=100),
                              include_metrics: bool = False):
    portfolio(pid, db)
    end = date.today()
    start = end - timedelta(days=364)
    calendar_start, calendar_end = end + timedelta(days=1), end + timedelta(days=365)
    rows, unavailable, incomplete, no_distributions = [], [], [], []
    scheduled, calendar_unavailable, special_events, changes = [], [], [], []
    issuer_notices = []
    revisions = []
    scenario_excluded = {}
    stale = False
    ledger = valuation_trades(db, pid)
    splits = await split_schedule(db, ledger, end)
    timeline = listing_history(db)
    holdings = positions(ledger, end, splits=splits)
    last_trade = {}
    for trade in ledger:
        last_trade[trade.instrument_id] = max(trade.date, last_trade.get(trade.instrument_id, trade.date))
    for symbol, position in holdings.items():
        quantity = position['quantity']
        if not quantity and last_trade[symbol] < start:
            continue
        listing = timeline.active(symbol, end)
        notice = projection_notice(db.get(Instrument, listing), start, end) if quantity and listing in ISSUER_DIVIDEND_NOTICES else None
        if notice:
            issuer_notices.append(notice)
            scenario_excluded[listing] = 'issuer_suspension' if notice['action'] == 'suspended' else 'issuer_schedule_change'
        comparison_start = end - timedelta(days=815)
        start_of_listing = timeline.previous[listing].effective if listing in timeline.previous else comparison_start
        if quantity:
            try:
                calendar = await cached(db, f'dividend-calendar:{listing}:{calendar_start}:{calendar_end}',
                                        lambda: provider.upcoming_dividends(listing, calendar_start.isoformat(), calendar_end.isoformat()), 86400)
                if calendar['stale']:
                    calendar_unavailable.append(listing)
                else:
                    scheduled.extend({'instrument': listing, 'ex_date': day, 'payment_date': None,
                                      'amount': None, 'currency': None, 'status': 'date_announced', 'distribution_type': 'unknown',
                                      'quantity': str(quantity), 'quantity_as_of': end.isoformat(),
                                      'quantity_basis': 'current_position', 'source': 'EODHD'}
                                     for day in calendar['data'] if calendar_start.isoformat() <= day <= calendar_end.isoformat())
            except ProviderError:
                calendar_unavailable.append(listing)
        try:
            observed, delayed = await listing_dividends(db, timeline, listing, max(comparison_start, start_of_listing), end,
                                                       revisions=revisions)
        except ProviderError:
            unavailable.append(listing)
            if quantity:
                scenario_excluded.setdefault(listing, 'unavailable')
            continue
        stale |= delayed
        distributions = [row for row in observed if row['date'] >= start.isoformat()]
        cancelled_day = notice['cancelled_payment_date'] if notice else None
        if cancelled_day and notice['cancelled_declared_on']:
            cancelled = (cancelled_day.isoformat(), notice['cancelled_declared_on'].isoformat())
            distributions = [row for row in distributions if (row['payment_date'], row.get('declared_at')) != cancelled]
        payable = [event for event in distributions if event['payment_date']
                   and calendar_start.isoformat() <= event['payment_date'] <= calendar_end.isoformat()]
        for event in dividend_events(ledger, symbol, payable, splits=splits):
            scheduled.append({'instrument': listing, 'ex_date': event['date'], 'payment_date': event['payment_date'],
                'record_date': event.get('record_date'), 'event_key': event_key(event),
                'amount': event['gross_estimate'], 'currency': event['currency'], 'quantity': event['quantity'],
                'distribution_type': event['distribution_type'], 'period': event.get('period'),
                'quantity_as_of': event['eligible_as_of'], 'quantity_basis': 'eligible_position',
                'status': 'payment_announced' if event['gross_estimate'] is not None else 'date_announced',
                'source': 'EODHD', 'stale': delayed})
        if not quantity:
            continue
        cuts = [row for row in declared_dividend_cuts(observed) if row['declared_at'] >= start.isoformat()]
        changes.extend({**row, 'instrument': listing, 'stale': delayed} for row in cuts)
        if start_of_listing > start:
            incomplete.append(listing)
        elif not distributions:
            no_distributions.append(listing)
        elif any(row.get('adjusted_per_share') is None or not row['currency'] for row in distributions):
            incomplete.append(listing)
        recurring_units = {row['currency'] for row in distributions
                           if row['currency'] and distribution_type(row.get('period')) != 'special'}
        special_events.extend({**event, 'instrument': listing} for event in distributions
                              if event['distribution_type'] == 'special')
        if notice:
            continue
        if cuts:
            scenario_excluded[listing] = 'distribution_cut'
        elif len(recurring_units) > 1:
            scenario_excluded[listing] = 'currency_change'
        elif listing in incomplete:
            scenario_excluded[listing] = 'incomplete'
        rows.extend({**row, 'quantity_as_of': end.isoformat(), 'quantity_basis': 'current_position', 'source': 'EODHD'}
                    for row in trailing_projection(listing, quantity, distributions, changes=cuts))
    scenario = {} if scenario_years is None else {'scenario': dividend_scenario(
        rows, scenario_excluded, scenario_years, growth_percent, reinvestment_yield_percent)}
    metrics = {} if not include_metrics else {'metrics': await personal_dividend_metrics(
        db, pid, end, ledger, holdings, rows, scenario_excluded, timeline, splits)}
    return {'data': rows, 'totals': dividend_totals(rows, 'annual_estimate'),
            'period_start': start, 'period_end': end, 'source': 'EODHD', 'unavailable': unavailable,
            'forecast_from': calendar_start, 'forecast_through': calendar_end,
            'incomplete': incomplete, 'no_distributions': no_distributions, 'stale': stale,
            'scheduled': sorted(scheduled, key=lambda event: event['payment_date'] or event['ex_date']),
            'calendar_unavailable': calendar_unavailable, 'special_events': special_events, 'changes': changes,
            'issuer_notices': issuer_notices, 'revisions': recent_dividend_revisions(revisions),
            **scenario, **metrics}


@router.get('/api/v1/portfolios/{pid}/instruments/{symbol}/dividends')
async def instrument_dividends(pid: str, symbol: str, start: date | None = None, db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    instrument(db, symbol)
    end = date.today()
    start = start or end.replace(month=1, day=1)
    interval(start, end)
    projection_start = end - timedelta(days=364)
    observations_start = date(end.year - 4, 1, 1)
    fetch_start = min(start, projection_start, observations_start)
    timeline = listing_history(db)
    root = timeline.root(symbol)
    listing = timeline.active(root, end)
    notice = projection_notice(db.get(Instrument, listing), projection_start, end) if listing in ISSUER_DIVIDEND_NOTICES else None
    aliases = {listing, root, *[old for old in timeline.next if timeline.root(old) == root]}
    ledger = [trade for trade in valuation_trades(db, pid) if trade.instrument_id == root]
    prev = active_dividend_payments().where(DividendPayment.instrument_id.in_(aliases),
                                        DividendPayment.payment_date.between(start, end))
    if pid != 'aggregated':
        prev = prev.where(DividendPayment.portfolio_id == pid)
    recorded = jsonable_encoder(list(db.scalars(prev.order_by(DividendPayment.payment_date.desc(), DividendPayment.id))),
                                custom_encoder={Decimal: str})
    issues, events, projection, changes = [], [], [], []
    stale = False
    observations = None
    revisions = []
    try:
        distributions, stale = await listing_dividends(db, timeline, root, fetch_start, end, revisions=revisions)
        observations = distribution_observations(distributions, observations_start, end)
        splits = await split_schedule(db, ledger, end)
        historical = [row for row in distributions if row['date'] >= start.isoformat()
                      or (row['payment_date'] and row['payment_date'] >= start.isoformat())]
        if ledger:
            events = dividend_events(ledger, root, historical, splits=splits)
        else:
            events = [{**row, 'instrument': root, 'quantity': None, 'gross_estimate': None} for row in historical]
        start_of_listing = timeline.previous[listing].effective if listing in timeline.previous else observations_start
        if start_of_listing > projection_start:
            issues.append('A previsão cobre apenas o ticker atual. A base de ajuste dos códigos anteriores pode ser diferente.')
        recent = [row for row in distributions if row['date'] >= max(projection_start, start_of_listing).isoformat()]
        if any(row['adjusted_per_share'] is None or not row['currency'] for row in recent):
            issues.append('A estimativa tem cobertura parcial no período de referência.')
        quantity = positions(ledger, end, splits=splits).get(root, {}).get('quantity', Decimal(0))
        if quantity:
            current_listing = [row for row in distributions if row['date'] >= start_of_listing.isoformat()]
            cuts = [row for row in declared_dividend_cuts(current_listing) if row['declared_at'] >= projection_start.isoformat()]
            changes = [{**row, 'instrument': listing, 'stale': stale} for row in cuts]
            if not notice:
                projection = trailing_projection(listing, quantity, recent, changes=cuts)
    except (ProviderError, IncompleteData) as error:
        issues.append(str(error))
    explicit = explicit_dividend_matches(db, [item['id'] for item in recorded])
    events, unmatched = reconcile_dividends(events, [{**row, 'instrument_id': root} for row in recorded], explicit)
    events = [{**row, 'instrument': timeline.active(root, date.fromisoformat(row['date']))} for row in events]
    return {'data': sorted(events, key=lambda event: event['date'], reverse=True), 'unmatched_payments': unmatched,
            'projection': projection, 'from': start, 'through': end, 'projection_start': projection_start,
            'issues': issues, 'source': 'EODHD', 'stale': stale, 'observations': observations, 'changes': changes,
            'issuer_notices': [notice] if notice else [], 'revisions': recent_dividend_revisions(revisions)}
