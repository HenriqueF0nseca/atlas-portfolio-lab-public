from datetime import date
from hashlib import sha256
import json
from typing import Literal

from sqlalchemy import and_, literal, or_, select, tuple_, union_all
from sqlalchemy.orm import Session

from .db import CashConversion, CashEntry, DividendPayment, SplitSettlement, Transaction
from .transaction_pages import InvalidTransactionPage, PageCursor, filter_trades

ActivityFilter = Literal['all', 'DIVIDEND', 'CASH']


def activity_page(db: Session, account: str, limit: int, cursor: str | None, *,
                  activity: ActivityFilter, start: date | None, end: date | None, q: str):
    if start and end and start > end:
        raise InvalidTransactionPage('A data final deve ser igual ou posterior à inicial.')
    term = q.strip().lower()
    scope = sha256(json.dumps(['activity', account, activity, str(start), str(end), term]).encode()).hexdigest()

    def entries(model, day, category, account_filter, *conditions):
        statement = select(day.label('day'), model.id.label('entry_id'), literal(category).label('category')).where(*conditions)
        if account != 'aggregated':
            statement = statement.where(account_filter)
        if start:
            statement = statement.where(day >= start)
        if end:
            statement = statement.where(day <= end)
        return statement

    candidates = []
    if activity == 'all':
        candidates.append(filter_trades(entries(Transaction, Transaction.date, 'trade',
                                               Transaction.portfolio_id == account), None, term))
    if activity in ('all', 'DIVIDEND'):
        payments = entries(DividendPayment, DividendPayment.payment_date, 'dividend',
                           DividendPayment.portfolio_id == account, DividendPayment.voided_at.is_(None))
        candidates.append(payments.where(DividendPayment.instrument_id.icontains(term, autoescape=True)) if term else payments)
    if activity in ('all', 'CASH'):
        if not term:
            candidates.append(entries(CashEntry, CashEntry.date, 'cash',
                                      or_(CashEntry.from_portfolio_id == account, CashEntry.to_portfolio_id == account)))
            conversion_scope = or_(CashConversion.from_portfolio_id == account, CashConversion.to_portfolio_id == account)
            candidates.append(entries(CashConversion, CashConversion.date, 'conversion', conversion_scope))
            candidates.append(entries(CashConversion, CashConversion.reversal_date, 'reversal', conversion_scope,
                                      CashConversion.reversal_date.is_not(None)))
        splits = entries(SplitSettlement, SplitSettlement.payment_date, 'split', SplitSettlement.portfolio_id == account)
        candidates.append(splits.where(SplitSettlement.instrument_id.icontains(term, autoescape=True)) if term else splits)

    combined = union_all(*candidates).subquery() if len(candidates) > 1 else candidates[0].subquery()
    keys = combined.c
    page = select(keys.day, keys.entry_id, keys.category)
    if cursor:
        position = PageCursor.decode(cursor, scope)
        category, separator, identifier = position.trade_id.partition(':')
        if not separator or category not in {'trade', 'dividend', 'cash', 'conversion', 'reversal', 'split'} or not identifier:
            raise InvalidTransactionPage('Cursor de transações inválido.')
        page = page.where(tuple_(keys.day, keys.category, keys.entry_id) < (position.day, category, identifier))
    page = page.order_by(keys.day.desc(), keys.category.desc(), keys.entry_id.desc()).limit(limit + 1).subquery()
    keys = page.c
    query = (select(keys.day, keys.entry_id, keys.category, Transaction, DividendPayment, CashEntry, CashConversion, SplitSettlement)
             .select_from(page)
             .outerjoin(Transaction, and_(keys.category == 'trade', keys.entry_id == Transaction.id))
             .outerjoin(DividendPayment, and_(keys.category == 'dividend', keys.entry_id == DividendPayment.id))
             .outerjoin(CashEntry, and_(keys.category == 'cash', keys.entry_id == CashEntry.id))
             .outerjoin(CashConversion, and_(keys.category.in_(('conversion', 'reversal')), keys.entry_id == CashConversion.id))
             .outerjoin(SplitSettlement, and_(keys.category == 'split', keys.entry_id == SplitSettlement.id))
             .order_by(keys.day.desc(), keys.category.desc(), keys.entry_id.desc()))
    rows = db.execute(query).all()
    data = []
    for day, identifier, category, trade, dividend, cash, conversion, split in rows[:limit]:
        if trade:
            data.append(trade)
        elif dividend:
            data.append({'id': identifier, 'kind': 'DIVIDEND', 'instrument_id': dividend.instrument_id, 'date': day,
                         'currency': dividend.currency, 'amount': dividend.received_amount, 'withheld_tax': dividend.withheld_tax})
        elif cash:
            direction = 'internal' if cash.kind == 'TRANSFER' and account == 'aggregated' else (
                'out' if cash.kind == 'WITHDRAWAL' or cash.from_portfolio_id == account else 'in')
            data.append({'id': identifier, 'kind': 'CASH', 'date': day, 'currency': cash.currency,
                         'amount': cash.amount, 'type': cash.kind, 'direction': direction})
        elif conversion:
            reverse = category == 'reversal'
            currency, amount = conversion.from_currency, conversion.from_amount
            counter_currency, counter_amount = conversion.to_currency, conversion.to_amount
            direction = 'internal' if account == 'aggregated' or conversion.from_portfolio_id == conversion.to_portfolio_id else (
                'in' if (account == conversion.from_portfolio_id) == reverse else 'out')
            data.append({'id': conversion.reversal_id if reverse else identifier, 'kind': 'CASH', 'date': day,
                         'currency': currency, 'amount': amount, 'counter_currency': counter_currency,
                         'counter_amount': counter_amount, 'fee': conversion.fee,
                         'type': 'CONVERSION_REVERSAL' if reverse else 'CONVERSION', 'direction': direction})
        elif split:
            data.append({'id': identifier, 'kind': 'CASH', 'date': day, 'currency': split.currency, 'amount': split.amount,
                         'instrument_id': split.instrument_id, 'type': 'SPLIT_SETTLEMENT', 'direction': 'in'})

    next_cursor = None
    if len(rows) > limit:
        day, identifier, category = rows[limit - 1][:3]
        next_cursor = PageCursor(scope=scope, day=day, trade_id=f'{category}:{identifier}').encode()
    return {'data': data, 'next_cursor': next_cursor}
