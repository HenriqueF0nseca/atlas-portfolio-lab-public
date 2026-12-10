from fastapi import APIRouter
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from fastapi import Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import AwareDatetime, BaseModel, Field, model_validator
from sqlalchemy import select
from sqlalchemy.orm import Session as DBSession
from typing import Literal
from uuid import UUID, uuid4
from .corporate_actions import NewSplitSettlement, split_disposal
from .db import DividendPaymentRevision, SplitSettlement, Transaction, TransactionReceipt, TransactionRevision
from .dependencies import db_session, instrument, interval, lock_transaction_account, portfolio
from .engine import IncompleteData, dated_value, positions
from .ledger_queries import listing_history, split_settlements, trades, valuation_trades
from .market_services import get_prices, split_schedule
from .portfolio_activity import ActivityFilter, activity_page
from .trade_order import needs_review, trade_groups
from .transaction_contracts import ActivityPage, LedgerTransaction, TransactionPage
from .transaction_pages import InvalidTransactionPage, transaction_page


router = APIRouter(tags=['Transactions'])


class TransactionAmounts(BaseModel):
    date:date
    executed_at: AwareDatetime | None = None
    day_order: int | None = Field(default=None, ge=1, le=1000000)
    quantity:Decimal=Field(gt=0,max_digits=24,decimal_places=8)
    price:Decimal=Field(gt=0,max_digits=24,decimal_places=8)
    fees:Decimal=Field(default=Decimal(0),ge=0,max_digits=24,decimal_places=8)
    fee_currency: str | None = Field(default=None, pattern=r'^[A-Z]{3}$')

    @model_validator(mode='after')
    def validate_execution_date(self):
        if self.executed_at and (self.executed_at.date() != self.date or self.executed_at > datetime.now(timezone.utc)):
            raise ValueError('A hora de execução deve corresponder à data indicada e já ter ocorrido.')
        return self


class NewTransaction(TransactionAmounts):
    instrument_id: str = Field(pattern=r'^[A-Za-z0-9^_.-]{1,80}$')
    side: Literal['BUY', 'SELL']
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    request_id: UUID | None = None


class TransactionCorrection(TransactionAmounts):
    version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')


class TransactionVoid(BaseModel):
    version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')


class ConfirmTradeOrder(BaseModel):
    instrument_id: str = Field(pattern=r'^[A-Za-z0-9^_.-]{1,80}$')
    date: date
    ids: list[str] = Field(min_length=2, max_length=1000)
    versions: dict[str, int]


async def fee_conversion(db, trade_currency, fee_currency, fee, day):
    if not fee or not fee_currency or trade_currency == fee_currency:
        return {'fee_fx_date': None, 'fee_fx_rate': None}
    if {trade_currency, fee_currency} != {'USD', 'EUR'}:
        raise HTTPException(422, 'Só é possível converter comissões entre USD e EUR.')
    fx = await get_prices(db, 'EURUSD.FOREX', day - timedelta(days=4), day, commit=False)
    if fx['stale']:
        raise IncompleteData('A taxa EUR/USD da comissão está desatualizada.')
    rate, fx_date, _ = dated_value(fx['data'], day)
    if rate <= 0:
        raise IncompleteData('Taxa EUR/USD inválida para a comissão.')
    effective_rate = rate if fee_currency == 'EUR' else Decimal(1) / rate
    if not Decimal('0.0000000000000001') <= effective_rate <= Decimal('99999999999999.9999999999999999'):
        raise IncompleteData('Taxa EUR/USD fora da precisão suportada para a comissão.')
    return {'fee_fx_date': date.fromisoformat(fx_date), 'fee_fx_rate': effective_rate.quantize(Decimal('0.0000000000000001'))}


@router.get('/api/v1/portfolios/{pid}/transactions', response_model=list[LedgerTransaction])
def transactions(pid:str,db:DBSession=Depends(db_session)):
    portfolio(pid, db)
    return trades(db, pid)


@router.get('/api/v1/portfolios/{pid}/transactions/page', response_model=TransactionPage | ActivityPage)
def paged_transactions(pid: str, limit: int = Query(20, ge=1, le=100),
                       cursor: str | None = Query(None, min_length=1, max_length=512),
                       side: Literal['BUY', 'SELL'] | None = None, start: date | None = None,
                       end: date | None = None, q: str = Query('', max_length=80), activity: ActivityFilter | None = None,
                       db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    try:
        if activity and not side:
            return activity_page(db, pid, limit, cursor, activity=activity, start=start, end=end, q=q)
        return transaction_page(db, pid, limit, cursor, side=side, start=start, end=end, q=q)
    except InvalidTransactionPage as error:
        raise HTTPException(422, str(error)) from error


async def validate_transaction_ledger(db, existing):
    existing = listing_history(db).ledger(existing)
    for (_, symbol, day), rows in trade_groups(existing).items():
        chosen = [row for row in rows if row.day_order is not None]
        if len({row.day_order for row in chosen}) != len(chosen):
            raise HTTPException(422, f'{symbol}: a ordem em {day} tem posições repetidas.')
        timed = [row.executed_at for row in sorted(chosen, key=lambda row: row.day_order) if row.executed_at]
        if timed != sorted(timed):
            raise HTTPException(422, f'{symbol}: a ordem em {day} contradiz as horas de execução.')
    splits = await split_schedule(db, existing, date.today(), commit=False)
    try:
        return positions(existing, date.today(), splits=splits), splits
    except ValueError as error:
        raise HTTPException(422, str(error)) from None


@router.get('/api/v1/portfolios/{pid}/trade-order-review')
def trade_order_review(pid: str, db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    ledger = listing_history(db).ledger(trades(db, pid))
    groups = trade_groups(ledger)
    return jsonable_encoder([
        {'portfolio_id': account, 'instrument_id': symbol, 'date': day, 'rows': [
            {'id': row.id, 'side': row.side, 'quantity': str(row.quantity), 'price': str(row.price),
             'currency': row.currency, 'executed_at': row.executed_at, 'version': row.version}
            for row in rows]}
        for (account, symbol, day), rows in groups.items() if needs_review(rows)
    ])


@router.put('/api/v1/portfolios/{pid}/trade-order-review')
async def confirm_trade_order(pid: str, body: ConfirmTradeOrder, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    timeline = listing_history(db)
    transactions = trades(db, pid)
    listing = timeline.root(body.instrument_id)
    actual = {row.id: row for row in transactions if row.date == body.date and timeline.root(row.instrument_id) == listing}
    if len(body.ids) != len(actual) or set(body.ids) != set(actual):
        raise HTTPException(409, 'A lista de operações mudou. Atualiza a página e revê a ordem.')
    if body.versions != {identifier: row.version for identifier, row in actual.items()}:
        raise HTTPException(409, 'Uma operação foi corrigida. Atualiza a página e revê a ordem.')
    ledger = valuation_trades(db, pid)
    changes = []
    for priority, identifier in enumerate(body.ids, start=1):
        row = actual[identifier]
        if row.day_order != priority:
            before = jsonable_encoder(row, custom_encoder={Decimal: str})
            row.day_order = priority
            row.version += 1
            changes.append(TransactionRevision(transaction_id=row.id, version=row.version, changed_at=datetime.now(timezone.utc),
                reason='Ordem das operações do dia confirmada', previous=before,
                updated=jsonable_encoder(row, custom_encoder={Decimal: str})))
    with db.no_autoflush:
        related = [row for row in ledger if row.instrument_id == listing]
        unresolved = [day for (_, _, day), rows in trade_groups(related).items() if day > body.date and needs_review(rows)]
        if unresolved:
            related = [row for row in related if row.date < min(unresolved)]
        await validate_transaction_ledger(db, related)
    db.add_all(changes)
    db.commit()
    return {'date': body.date, 'instrument_id': listing, 'ids': body.ids}


@router.post('/api/v1/portfolios/{pid}/transactions', status_code=201, response_model=LedgerTransaction)
async def add_transaction(pid: str, body: NewTransaction, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    identifier = f'{pid}:{body.request_id}' if body.request_id else str(uuid4())
    fields = body.model_dump(exclude={'request_id'})
    payload = jsonable_encoder(fields, custom_encoder={
        Decimal: lambda number: format(number.normalize(), 'f'),
        datetime: lambda value: value.astimezone(timezone.utc).isoformat(),
    })
    if body.request_id:
        receipt = db.get(TransactionReceipt, identifier)
        if receipt:
            if receipt.payload != payload:
                raise HTTPException(409, 'A referência já foi usada para outra operação.')
            return receipt.response
    item = instrument(db, body.instrument_id)
    if body.currency != item.currency or body.date > date.today():
        raise HTTPException(422, 'Moeda incompatível ou data futura')
    fields.update(await fee_conversion(db, item.currency, body.fee_currency, body.fees, body.date))
    row = Transaction(id=identifier, portfolio_id=pid, is_demo=False, **fields)
    await validate_transaction_ledger(db, valuation_trades(db, pid) + [row])
    db.add(row)
    db.flush()
    db.refresh(row)
    response = jsonable_encoder(row, custom_encoder={Decimal: str})
    if body.request_id:
        db.add(TransactionReceipt(transaction_id=row.id, payload=payload, response=response))
    db.commit()
    return response


def editable_transaction(db, pid, trade_id):
    row = db.get(Transaction, trade_id)
    if row is None or row.portfolio_id != pid:
        raise HTTPException(404, 'Transação inexistente nesta conta.')
    return row


@router.get('/api/v1/portfolios/{pid}/transactions/{trade_id}/revisions')
def transaction_revisions(pid: str, trade_id: str, db: DBSession = Depends(db_session)):
    editable_transaction(db, pid, trade_id)
    return list(db.scalars(select(TransactionRevision).where(TransactionRevision.transaction_id == trade_id)
                           .order_by(TransactionRevision.version.desc())))


def void_ledger_entry(db, row, reason, changed_at):
    before = jsonable_encoder(row, custom_encoder={Decimal: str})
    row.voided_at = changed_at
    row.version += 1
    after = jsonable_encoder(row, custom_encoder={Decimal: str})
    audit = {'version': row.version, 'changed_at': changed_at, 'reason': reason,
             'previous': before, 'updated': after}
    if isinstance(row, Transaction):
        db.add(TransactionRevision(transaction_id=row.id, **audit))
    else:
        db.add(DividendPaymentRevision(payment_id=row.id, **audit))
    return after


@router.put('/api/v1/portfolios/{pid}/transactions/{trade_id}/void', response_model=LedgerTransaction)
async def void_transaction(pid: str, trade_id: str, body: TransactionVoid, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    row = editable_transaction(db, pid, trade_id)
    if row.is_demo:
        raise HTTPException(422, 'A operação inicial de demonstração é fixa.')
    reason = body.reason.strip()
    if row.voided_at is not None:
        revision = db.get(TransactionRevision, (row.id, row.version))
        if revision and body.version == row.version - 1 and revision.reason == reason:
            return revision.updated
        raise HTTPException(409, 'A operação já foi anulada.')
    if body.version != row.version:
        raise HTTPException(409, 'A operação foi alterada. Atualize o histórico antes de anular.')

    symbol = listing_history(db).root(row.instrument_id)
    remaining = [trade for trade in valuation_trades(db, pid)
                 if trade.instrument_id == symbol and getattr(trade, 'trade', trade) is not row]
    await validate_transaction_ledger(db, remaining)
    after = void_ledger_entry(db, row, reason, datetime.now(timezone.utc))
    db.commit()
    return after


@router.patch('/api/v1/portfolios/{pid}/transactions/{trade_id}', response_model=LedgerTransaction)
async def correct_transaction(pid: str, trade_id: str, body: TransactionCorrection,
                              db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    row = editable_transaction(db, pid, trade_id)
    if row.is_demo:
        raise HTTPException(422, 'A operação inicial de demonstração é fixa.')
    if row.voided_at is not None:
        raise HTTPException(409, 'A operação já foi anulada.')
    if row.version != body.version:
        raise HTTPException(409, 'A operação foi alterada. Atualize o histórico antes de corrigir.')
    if body.date > date.today():
        raise HTTPException(422, 'A data da operação não pode ser futura.')
    fields = body.model_dump(exclude={'version', 'reason'})
    for optional in ('fee_currency', 'day_order'):
        if optional not in body.model_fields_set:
            fields[optional] = getattr(row, optional)
    if all(getattr(row, key) == value for key, value in fields.items()):
        raise HTTPException(422, 'Altere pelo menos um campo da operação.')
    before = jsonable_encoder(row, custom_encoder={Decimal: str})
    if not (body.fees and row.fee_fx_rate and row.date == body.date and row.fee_currency == fields['fee_currency']):
        fields.update(await fee_conversion(db, row.currency, fields['fee_currency'], body.fees, body.date))
    existing = valuation_trades(db, pid)
    for key, value in fields.items():
        setattr(row, key, value)
    row.version += 1
    with db.no_autoflush:
        await validate_transaction_ledger(db, existing)
    db.flush()
    db.refresh(row)
    after = jsonable_encoder(row, custom_encoder={Decimal: str})
    db.add(TransactionRevision(transaction_id=row.id, version=row.version, changed_at=datetime.now(timezone.utc),
                               reason=body.reason.strip(), previous=before, updated=after))
    db.commit()
    return after


@router.get('/api/v1/portfolios/{pid}/split-settlements')
def listed_split_settlements(pid: str, start: date, end: date = Query(default_factory=date.today),
                             db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    return jsonable_encoder(split_settlements(db, pid, start, end), custom_encoder={Decimal: str})


@router.post('/api/v1/portfolios/{pid}/split-settlements', status_code=201)
async def save_split_settlement(pid: str, body: NewSplitSettlement, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    identifier = str(body.request_id)
    fields = body.model_dump(exclude={'request_id'})
    fields['reference'] = body.reference.strip()
    existing = db.get(SplitSettlement, identifier)
    if existing:
        if existing.portfolio_id != pid or any(getattr(existing, key) != value for key, value in fields.items()):
            raise HTTPException(409, 'A referência já foi usada para outra liquidação.')
        return jsonable_encoder(existing, custom_encoder={Decimal: str})
    item = instrument(db, body.instrument_id)
    if item.currency != body.currency:
        raise HTTPException(422, 'O pagamento deve usar a moeda do listing.')
    if db.scalar(select(SplitSettlement.id).where(
        SplitSettlement.portfolio_id == pid, SplitSettlement.instrument_id == item.id,
        SplitSettlement.split_date == body.split_date,
    )):
        raise HTTPException(409, 'Já existe uma liquidação para este split e conta.')
    row = SplitSettlement(id=identifier, portfolio_id=pid, **fields)
    ledger = listing_history(db).ledger(valuation_trades(db, pid) + [split_disposal(row)])
    splits = await split_schedule(db, ledger, date.today(), commit=False, require_provider=True)
    try:
        positions(ledger, date.today(), splits=splits)
    except ValueError as error:
        raise HTTPException(422, str(error)) from None
    db.add(row)
    db.commit()
    db.refresh(row)
    return jsonable_encoder(row, custom_encoder={Decimal: str})
