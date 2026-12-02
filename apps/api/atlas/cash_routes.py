import asyncio
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict
from sqlalchemy import and_, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session as DBSession

from .cash import CashConversionReversal, CashEntryCorrection, CashKind, NewCashConversion, NewCashEntry
from .db import CashConversion, CashEntry, CashEntryRevision
from .dependencies import db_session, interval, portfolio
from .engine import IncompleteData, PriceLookup
from .market_services import get_prices
from .provider import ProviderError


class CashEntryView(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    date: date
    kind: CashKind
    currency: str
    amount: Decimal
    from_portfolio_id: str | None
    to_portfolio_id: str | None
    version: int


def conversion_rows(db, pid, start, end):
    query = select(CashConversion)
    if pid != 'aggregated':
        query = query.where(or_(CashConversion.from_portfolio_id == pid, CashConversion.to_portfolio_id == pid))
    if start:
        original = CashConversion.date >= start
        reversal = CashConversion.reversal_date >= start
        if end:
            original = and_(original, CashConversion.date <= end)
            reversal = and_(reversal, CashConversion.reversal_date <= end)
        query = query.where(or_(original, reversal))
    elif end:
        query = query.where(CashConversion.date <= end)
    return list(db.scalars(query.order_by(CashConversion.date.desc(), CashConversion.id)))


def display_conversion(row):
    return {**jsonable_encoder(row, custom_encoder={Decimal: str}), 'rate': str(row.to_amount / row.from_amount)}


router = APIRouter(prefix='/api/v1', tags=['Cash'])

@router.get('/portfolios/{pid}/cash-entries', response_model=list[CashEntryView])
def cash_entries(pid: str, start: date, end: date = Query(default_factory=date.today), db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    query = select(CashEntry).where(CashEntry.date.between(start, end))
    if pid != 'aggregated':
        query = query.where(or_(CashEntry.from_portfolio_id == pid, CashEntry.to_portfolio_id == pid))
    rows = list(db.scalars(query.order_by(CashEntry.date.desc(), CashEntry.id)))
    return rows


@router.post('/cash-entries', status_code=201, response_model=CashEntryView)
def record_cash(body: NewCashEntry, db: DBSession = Depends(db_session)):
    for pid in (body.from_portfolio_id, body.to_portfolio_id):
        if pid is not None:
            portfolio(pid, db)
    fields = body.model_dump(exclude={'request_id'})
    identifier = str(body.request_id)
    db.execute(insert(CashEntry).values(id=identifier, **fields).on_conflict_do_nothing(index_elements=['id']))
    row = db.scalar(select(CashEntry).where(CashEntry.id == identifier).with_for_update())
    first_edit = db.get(CashEntryRevision, (identifier, 2)) if row.version > 1 else None
    snapshot = first_edit.previous if first_edit else jsonable_encoder(row, custom_encoder={Decimal: str})
    original = NewCashEntry.model_validate({**snapshot, 'request_id': identifier}).model_dump(exclude={'request_id'})
    if original != fields:
        raise HTTPException(409, 'Esta referência já corresponde a outro movimento de caixa.')
    db.commit()
    return snapshot


@router.get('/cash-entries/{entry_id}/revisions')
def cash_entry_revisions(entry_id: UUID, db: DBSession = Depends(db_session)):
    identifier = str(entry_id)
    if db.get(CashEntry, identifier) is None:
        raise HTTPException(404, 'Movimento de caixa inexistente.')
    return list(db.scalars(select(CashEntryRevision).where(CashEntryRevision.entry_id == identifier)
                           .order_by(CashEntryRevision.version.desc())))


@router.patch('/cash-entries/{entry_id}', response_model=CashEntryView)
def correct_cash_entry(entry_id: UUID, body: CashEntryCorrection, db: DBSession = Depends(db_session)):
    identifier = str(entry_id)
    row = db.scalar(select(CashEntry).where(CashEntry.id == identifier).with_for_update())
    if row is None:
        raise HTTPException(404, 'Movimento de caixa inexistente.')
    if body.version != row.version:
        raise HTTPException(409, 'O movimento mudou. Atualize o extrato antes de corrigir.')
    previous = jsonable_encoder(row, custom_encoder={Decimal: str})
    if body.date == row.date and body.amount == row.amount:
        return previous
    row.date, row.amount = body.date, body.amount
    row.version += 1
    db.flush()
    db.refresh(row)
    updated = jsonable_encoder(row, custom_encoder={Decimal: str})
    db.add(CashEntryRevision(entry_id=identifier, version=row.version, changed_at=datetime.now(timezone.utc),
                             reason=body.reason.strip(), previous=previous, updated=updated))
    db.commit()
    return updated


@router.get('/portfolios/{pid}/cash-conversions')
async def listed_conversions(pid: str, start: date, end: date = Query(default_factory=date.today),
                             db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    conversions = conversion_rows(db, pid, start, end)
    results = [display_conversion(row) for row in conversions]
    supported = [(row, result) for row, result in zip(conversions, results)
                 if {row.from_currency, row.to_currency} == {'EUR', 'USD'} and start <= row.date <= end]
    if supported:
        first_day = min(row.date for row, _ in supported)
        since = max(first_day, date.min + timedelta(days=4)) - timedelta(days=4)
        until = max(row.date for row, _ in supported)
        try:
            prices = await asyncio.wait_for(get_prices(db, 'EURUSD.FOREX', since, until), timeout=3)
        except (ProviderError, TimeoutError):
            return results
        if prices['stale']:
            return results
        lookup = PriceLookup(prices['data'])
        for row, result in supported:
            try:
                reference, on_date, _ = lookup.at(row.date)
            except IncompleteData:
                continue
            if reference > 0:
                result['reference'] = {'rate': str(reference if row.from_currency == 'EUR' else Decimal(1) / reference),
                                       'date': on_date, 'source': prices['source']}
    return results


@router.post('/cash-conversions', status_code=201)
def record_conversion(body: NewCashConversion, db: DBSession = Depends(db_session)):
    portfolio(body.from_portfolio_id, db)
    portfolio(body.to_portfolio_id, db)
    fields = body.model_dump(exclude={'request_id'})
    identifier = str(body.request_id)
    db.execute(insert(CashConversion).values(id=identifier, **fields).on_conflict_do_nothing(index_elements=['id']))
    row = db.get(CashConversion, identifier)
    if any(getattr(row, key) != value for key, value in fields.items()):
        raise HTTPException(409, 'Esta referência já corresponde a outra conversão.')
    db.commit()
    db.refresh(row)
    return display_conversion(row)


@router.put('/cash-conversions/{conversion_id}/reversal')
def reverse_conversion(conversion_id: UUID, body: CashConversionReversal, db: DBSession = Depends(db_session)):
    row = db.scalar(select(CashConversion).where(CashConversion.id == str(conversion_id)).with_for_update())
    if row is None:
        raise HTTPException(404, 'Conversão inexistente.')
    if not row.date <= body.date <= date.today():
        raise HTTPException(422, 'A anulação deve ocorrer entre a data da conversão e hoje.')
    values = str(body.request_id), body.date, body.reason.strip()
    if row.reversal_id is not None:
        if values != (row.reversal_id, row.reversal_date, row.reversal_reason):
            raise HTTPException(409, 'A conversão já tem uma anulação registada.')
        return display_conversion(row)
    row.reversal_id, row.reversal_date, row.reversal_reason = values
    try:
        db.commit()
    except IntegrityError as error:
        if getattr(error.orig, 'sqlstate', None) != '23505':
            raise
        raise HTTPException(409, 'Esta referência de anulação já está em uso.') from error
    db.refresh(row)
    return display_conversion(row)
