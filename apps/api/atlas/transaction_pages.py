from base64 import b64decode, urlsafe_b64encode
from datetime import date
from hashlib import sha256
import json
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import select, tuple_
from sqlalchemy.orm import Session

from .db import Transaction


class InvalidTransactionPage(ValueError):
    pass


class PageCursor(BaseModel):
    scope: str = Field(pattern=r'^[a-f0-9]{64}$')
    day: date
    trade_id: str = Field(min_length=1, max_length=120)

    def encode(self):
        return urlsafe_b64encode(self.model_dump_json().encode()).decode().rstrip('=')

    @classmethod
    def decode(cls, value, scope):
        try:
            decoded = b64decode(value + '=' * (-len(value) % 4), altchars=b'-_', validate=True)
            cursor = cls.model_validate_json(decoded)
        except ValueError as error:
            raise InvalidTransactionPage('Cursor de transações inválido.') from error
        if cursor.scope != scope:
            raise InvalidTransactionPage('O cursor pertence a outra consulta. Volte à primeira página.')
        return cursor


def filter_trades(statement, side, q):
    term = q.strip().lower()
    statement = statement.where(Transaction.voided_at.is_(None))
    if side:
        statement = statement.where(Transaction.side == side)
    if term:
        statement = statement.where(Transaction.instrument_id.icontains(term, autoescape=True))
    return statement


def transaction_page(db: Session, account: str, limit: int, cursor: str | None, *,
                     side: Literal['BUY', 'SELL'] | None, start: date | None, end: date | None, q: str):
    if start and end and start > end:
        raise InvalidTransactionPage('A data final deve ser igual ou posterior à inicial.')
    term = q.strip().lower()
    scope = sha256(json.dumps([account, side, str(start), str(end), term]).encode()).hexdigest()
    statement = filter_trades(select(Transaction), side, term)
    if account != 'aggregated':
        statement = statement.where(Transaction.portfolio_id == account)
    if start:
        statement = statement.where(Transaction.date >= start)
    if end:
        statement = statement.where(Transaction.date <= end)
    if cursor:
        position = PageCursor.decode(cursor, scope)
        statement = statement.where(tuple_(Transaction.date, Transaction.id) < (position.day, position.trade_id))

    rows = list(db.scalars(statement.order_by(Transaction.date.desc(), Transaction.id.desc()).limit(limit + 1)))
    next_cursor = None
    if len(rows) > limit:
        last = rows[limit - 1]
        next_cursor = PageCursor(scope=scope, day=last.date, trade_id=last.id).encode()
    return {'data': rows[:limit], 'next_cursor': next_cursor}
