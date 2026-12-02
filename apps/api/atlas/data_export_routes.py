from fastapi import APIRouter
from datetime import date
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session as DBSession
from typing import Annotated, Literal
from .cash_routes import CashEntryView, conversion_rows, display_conversion
from .db import CashEntry, DividendPayment, Transaction
from .dependencies import db_session, portfolio
from .dividend_payment_routes import DividendPaymentView, active_dividend_payments
from .dividends import dividend_payments_csv
from .export_stream import ClosingStreamingResponse, export_chunks
from .ledger_queries import split_settlements
from .report_contracts import CSV_RESPONSE
from .transaction_contracts import LedgerTransaction
from .transaction_exports import trades_csv
from .transaction_pages import filter_trades


router = APIRouter(tags=['Exports'])


class ExportScope(BaseModel):
    account: str
    start: date | None
    end: date | None


class TransactionExport(ExportScope):
    kind: Literal['transactions']
    data: list[LedgerTransaction]


class DividendExport(ExportScope):
    kind: Literal['dividend-payments']
    data: list[DividendPaymentView]


class ExportedConversion(BaseModel):
    id: str
    date: date
    from_portfolio_id: str
    to_portfolio_id: str
    from_currency: str
    to_currency: str
    from_amount: Decimal
    to_amount: Decimal
    fee: Decimal
    rate: Decimal
    reversal_id: str | None
    reversal_date: date | None
    reversal_reason: str | None


class ExportedSplitSettlement(BaseModel):
    id: str
    portfolio_id: str
    instrument_id: str
    split_date: date
    payment_date: date
    quantity: Decimal
    amount: Decimal
    currency: str
    reference: str


class CashExport(ExportScope):
    kind: Literal['cash-entries']
    data: list[CashEntryView]
    conversions: list[ExportedConversion]
    split_settlements: list[ExportedSplitSettlement]


PortfolioExport = Annotated[TransactionExport | DividendExport | CashExport, Field(discriminator='kind')]


@router.get('/api/v1/portfolios/{pid}/exports/{kind}', response_model=PortfolioExport, responses=CSV_RESPONSE)
def export_portfolio(pid: str, kind: Literal['transactions', 'dividend-payments', 'cash-entries'],
                     start: date | None = None, end: date | None = None, side: Literal['BUY', 'SELL'] | None = None,
                     q: str = Query('', max_length=80), file_format: Literal['json', 'csv'] = Query('json', alias='format'),
                     year: int | None = Query(None, ge=1, le=9999), currency: str | None = Query(None, pattern=r'^[A-Z]{3}$'),
                     db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    if kind == 'dividend-payments' and year is not None:
        start = max(start or date.min, date(year, 1, 1))
        end = min(end or date.max, date(year, 12, 31))
    if start and end and start > end:
        raise HTTPException(422, 'A data final deve ser igual ou posterior à inicial.')
    if kind == 'cash-entries' and file_format != 'json':
        raise HTTPException(422, 'O formato CSV está disponível para transações e dividendos.')
    if kind == 'transactions':
        model, day = Transaction, Transaction.date
        scope = model.portfolio_id == pid
    elif kind == 'dividend-payments':
        model, day = DividendPayment, DividendPayment.payment_date
        scope = model.portfolio_id == pid
    else:
        model, day = CashEntry, CashEntry.date
        scope = or_(model.from_portfolio_id == pid, model.to_portfolio_id == pid)
    query = (active_dividend_payments() if kind == 'dividend-payments' else select(model)).order_by(day, model.id)
    if kind == 'transactions':
        query = filter_trades(query, side, q)
    if kind == 'dividend-payments' and currency:
        query = query.where(DividendPayment.currency == currency)
    if pid != 'aggregated':
        query = query.where(scope)
    if start:
        query = query.where(day >= start)
    if end:
        query = query.where(day <= end)
    headers = {'Content-Disposition': f'attachment; filename="atlas-{kind}.{file_format}"',
               'Cache-Control': 'private, no-store'}
    metadata = {'account': pid, 'kind': kind, 'start': start, 'end': end}
    if kind != 'cash-entries':
        csv = (trades_csv if kind == 'transactions' else dividend_payments_csv) if file_format == 'csv' else None
        return ClosingStreamingResponse(export_chunks(query, csv=csv, metadata=metadata),
                                        media_type='text/csv' if csv else 'application/json', headers=headers)
    payload = {**metadata, 'data': list(db.scalars(query)),
               'conversions': [display_conversion(row) for row in conversion_rows(db, pid, start, end)],
               'split_settlements': split_settlements(db, pid, start, end)}
    return JSONResponse(jsonable_encoder(payload, custom_encoder={Decimal: str}), headers=headers)
