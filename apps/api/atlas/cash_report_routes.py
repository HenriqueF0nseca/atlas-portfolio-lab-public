from fastapi import APIRouter
from datetime import date, timedelta
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from fastapi.responses import JSONResponse, Response
from sqlalchemy import or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session as DBSession
from typing import Literal
from .cash import CashKind, NewCashCheckpoint, cash_balance_summary
from .cash_routes import conversion_rows
from .cash_statement import cash_statement, statement_csv
from .db import CashCheckpoint, CashEntry, DividendPayment, Portfolio
from .dependencies import db_session, interval, lock_transaction_account, portfolio
from .dividend_payment_routes import active_dividend_payments
from .engine import FxLookup, IncompleteData
from .ledger_queries import split_settlements, trades
from .market_services import DailyCurrency, daily_fx
from .performance import change_currency
from .provider import ProviderError


router = APIRouter(tags=['Cash'])


def account_cash(db, pid, as_of):
    checkpoint_query = select(CashCheckpoint).where(CashCheckpoint.date <= as_of)
    payment_query = active_dividend_payments().where(DividendPayment.payment_date <= as_of)
    cash_query = select(CashEntry).where(CashEntry.date <= as_of)
    if pid != 'aggregated':
        checkpoint_query = checkpoint_query.where(CashCheckpoint.portfolio_id == pid)
        payment_query = payment_query.where(DividendPayment.portfolio_id == pid)
        cash_query = cash_query.where(or_(CashEntry.from_portfolio_id == pid, CashEntry.to_portfolio_id == pid))
    return (list(db.scalars(checkpoint_query)), [trade for trade in trades(db, pid) if trade.date <= as_of],
            list(db.scalars(payment_query)), list(db.scalars(cash_query)),
            conversion_rows(db, pid, None, as_of), split_settlements(db, pid, end=as_of))


@router.get('/api/v1/portfolios/{pid}/cash-statement')
def portfolio_cash_statement(pid: str, start: date, end: date = Query(default_factory=date.today),
                             kind: CashKind | None = None, file_format: Literal['json', 'csv'] = Query('json', alias='format'),
                             db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    groups = cash_statement(*account_cash(db, pid, end), start, end, pid, kind)
    if pid == 'aggregated':
        names = dict(db.execute(select(Portfolio.id, Portfolio.name)).all())
        for group in groups:
            group['account_name'] = names.get(group['portfolio_id'])
    headers = {'Cache-Control': 'private, no-store'}
    if file_format == 'csv':
        headers['Content-Disposition'] = 'attachment; filename="atlas-cash-statement.csv"'
        decimal_rows = jsonable_encoder(groups, custom_encoder={Decimal: lambda value: format(value, 'f')})
        return Response(statement_csv(decimal_rows, start, end), media_type='text/csv', headers=headers)
    return JSONResponse(jsonable_encoder({'data': groups, 'start': start, 'end': end}, custom_encoder={Decimal: str}),
                        headers=headers)


@router.get('/api/v1/portfolios/{pid}/cash-balances')
async def cash_balances(pid: str, as_of: date = Query(default_factory=date.today),
                        currency: DailyCurrency | None = None, db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    if as_of > date.today():
        raise HTTPException(422, 'A data do saldo não pode ser futura.')
    checkpoints, operations, payments, entries, conversions, settlements = account_cash(db, pid, as_of)
    balances = cash_balance_summary(checkpoints, operations, payments, entries, as_of, conversions, settlements)
    items = [row for row in balances['data'] if pid == 'aggregated' or row['portfolio_id'] == pid]
    balances['data'] = items
    if pid == 'aggregated':
        names = dict(db.execute(select(Portfolio.id, Portfolio.name)).all())
        for row in items + balances['statements']:
            row['account_name'] = names.get(row['portfolio_id'])
    if currency:
        balances['converted'] = {'currency': currency, 'value': None}
        if items and all(row['balance'] is not None for row in items):
            foreign = {row['currency'] for row in items if row['currency'] != currency and row['balance']}
            try:
                fx, metadata = await daily_fx(db, foreign, currency, as_of - timedelta(days=4), as_of)
                if any(item['stale'] for item in metadata):
                    raise IncompleteData('As taxas de câmbio estão em cache desatualizada.')
                lookup = FxLookup(fx)
                quotes = [lookup.quote(as_of, unit, currency) for unit in sorted(foreign)]
                balances['converted']['value'] = sum(change_currency(row['balance'], row['currency'], currency, as_of, lookup)
                                                     for row in items)
                if quotes:
                    balances['converted'].update(fx_date=min(quote.date for quote in quotes),
                                                 fx_rates=[quote.details() for quote in quotes])
            except (ProviderError, IncompleteData) as failure:
                balances['converted']['warning'] = str(failure)
    return jsonable_encoder(balances, custom_encoder={Decimal: str})


@router.post('/api/v1/portfolios/{pid}/cash-checkpoints', status_code=201)
def save_cash_checkpoint(pid: str, body: NewCashCheckpoint, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    fields = body.model_dump(exclude={'request_id'})
    identifier = str(body.request_id)
    db.execute(insert(CashCheckpoint).values(id=identifier, portfolio_id=pid, **fields).on_conflict_do_nothing())
    row = db.get(CashCheckpoint, identifier)
    if row is None:
        raise HTTPException(409, 'Já existe um saldo deste tipo para a conta, moeda e data indicadas.')
    if row.portfolio_id != pid or any(getattr(row, key) != value for key, value in fields.items()):
        raise HTTPException(409, 'A referência já foi usada para outro saldo.')
    db.commit()
    db.refresh(row)
    return jsonable_encoder(row, custom_encoder={Decimal: str})
