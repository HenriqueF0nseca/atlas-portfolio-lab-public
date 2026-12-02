from collections import defaultdict
from datetime import date, datetime, timezone
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, field_serializer
from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session as DBSession

from .db import DividendLink, DividendLinkRevocation, DividendPayment, DividendPaymentRevision
from .dependencies import db_session, instrument, interval, lock_transaction_account, portfolio
from .dividends import dividend_totals, monthly_dividends, payment_amounts, payment_duplicates


router = APIRouter(prefix='/api/v1/portfolios', tags=['Dividends'])


class DividendPaymentFields(BaseModel):
    payment_date: date
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    received_amount: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    withheld_tax: Decimal | None = Field(default=None, ge=0, max_digits=24, decimal_places=8)


class NewDividendPayment(DividendPaymentFields):
    request_id: UUID = Field(default_factory=uuid4)
    instrument_id: str = Field(pattern=r'^[A-Za-z0-9^_.-]{1,80}$')


class CorrectDividendPayment(DividendPaymentFields):
    version: int = Field(ge=1)
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')


class DividendPaymentView(BaseModel):
    id: str
    portfolio_id: str
    instrument_id: str
    payment_date: date
    currency: str
    received_amount: Decimal
    withheld_tax: Decimal | None
    origin: str
    version: int
    voided_at: datetime | None = None
    import_source: str | None = None
    external_reference: str | None = None

    @field_serializer('voided_at')
    def serialize_voided_at(self, stamp):
        return stamp.isoformat() if stamp else None


class DividendAmounts(BaseModel):
    net: Decimal
    known_tax: Decimal
    missing_tax: int
    gross: Decimal | None


class DuplicatePayments(BaseModel):
    first: DividendPaymentView
    second: DividendPaymentView


class ReconciledDividendPayment(DividendPaymentView):
    reconciled_ex_date: date | None = None


class DividendPaymentReport(BaseModel):
    data: list[ReconciledDividendPayment]
    monthly: dict[str, dict[str, Decimal]]
    totals: dict[str, Decimal]
    amounts: dict[str, DividendAmounts]
    monthly_amounts: dict[str, dict[str, DividendAmounts]]
    duplicates: list[DuplicatePayments] | None = None
    duplicates_truncated: bool | None = None


def active_dividend_payments():
    return select(DividendPayment).where(DividendPayment.voided_at.is_(None))


def dividend_match_state(db, payment_ids):
    active = {row.payment_id: row for row in db.scalars(select(DividendLink).where(DividendLink.payment_id.in_(payment_ids)))}
    latest = select(DividendLinkRevocation.payment_id, func.max(DividendLinkRevocation.id).label('last_id')).where(
        DividendLinkRevocation.payment_id.in_(payment_ids)).group_by(DividendLinkRevocation.payment_id).subquery()
    revoked = {row.payment_id: row for row in db.scalars(select(DividendLinkRevocation)
               .join(latest, DividendLinkRevocation.id == latest.c.last_id))}
    return active, revoked


def explicit_dividend_matches(db, payment_ids):
    active, revoked = dividend_match_state(db, payment_ids)
    return {**dict.fromkeys(revoked), **{key: row.event_key for key, row in active.items()}}


def revoke_association(db, row, reason):
    entry = DividendLinkRevocation(payment_id=row.payment_id, revoked_at=datetime.now(timezone.utc), reason=reason,
                                   association=jsonable_encoder(row))
    db.add(entry)
    db.delete(row)
    return entry


def get_dividend_payment(db, pid, payment_id, *, lock=False, include_voided=False):
    query = select(DividendPayment).where(DividendPayment.id == payment_id, DividendPayment.portfolio_id == pid)
    row = db.scalar(query.with_for_update() if lock else query)
    if not row:
        raise HTTPException(404, 'Pagamento inexistente nesta conta.')
    if row.voided_at is not None and not include_voided:
        raise HTTPException(409, 'O pagamento foi anulado.')
    return row


@router.post('/{pid}/dividend-payments', status_code=201, response_model=DividendPaymentView)
def record_dividend(pid: str, body: NewDividendPayment, db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    if pid == 'aggregated' or body.payment_date > date.today():
        raise HTTPException(422, 'Selecione uma conta concreta e uma data de recebimento até hoje.')
    instrument(db, body.instrument_id)
    fields = body.model_dump(exclude={'request_id'})
    identifier = str(body.request_id)
    db.execute(insert(DividendPayment).values(id=identifier, portfolio_id=pid, origin='manual', **fields)
               .on_conflict_do_nothing(index_elements=['id']))
    row = db.scalar(select(DividendPayment).where(DividendPayment.id == identifier).with_for_update())
    first = db.get(DividendPaymentRevision, (identifier, 2)) if row.version > 1 else None
    snapshot = first.previous if first else jsonable_encoder(row, custom_encoder={Decimal: str})
    original = NewDividendPayment.model_validate({**snapshot, 'request_id': identifier}).model_dump(exclude={'request_id'})
    if row.portfolio_id != pid or original != fields:
        raise HTTPException(409, 'Esta referência já corresponde a outro pagamento.')
    db.commit()
    return snapshot


@router.patch('/{pid}/dividend-payments/{payment_id}', response_model=DividendPaymentView)
def correct_dividend_payment(pid: str, payment_id: str, body: CorrectDividendPayment, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    row = get_dividend_payment(db, pid, payment_id, lock=True)
    if row.version != body.version:
        raise HTTPException(409, 'O pagamento mudou. Atualize a lista antes de corrigir.')
    if body.payment_date > date.today():
        raise HTTPException(422, 'Indique uma data de recebimento até hoje.')
    fields = body.model_dump(exclude={'version', 'reason'})
    previous = jsonable_encoder(row, custom_encoder={Decimal: str})
    if all(getattr(row, key) == value for key, value in fields.items()):
        return previous
    if (row.payment_date, row.currency) != (body.payment_date, body.currency):
        link = db.get(DividendLink, payment_id)
        if link:
            revoke_association(db, link, 'Data ou moeda alterada: ' + body.reason.strip()[:215])
    for key, value in fields.items():
        setattr(row, key, value)
    row.version += 1
    db.flush()
    db.refresh(row)
    updated = jsonable_encoder(row, custom_encoder={Decimal: str})
    db.add(DividendPaymentRevision(payment_id=payment_id, version=row.version, changed_at=datetime.now(timezone.utc),
                                   reason=body.reason.strip(), previous=previous, updated=updated))
    db.commit()
    return updated


@router.get('/{pid}/dividend-payments/{payment_id}/revisions')
def dividend_payment_revisions(pid: str, payment_id: str, db: DBSession = Depends(db_session)):
    get_dividend_payment(db, pid, payment_id, include_voided=True)
    return list(db.scalars(select(DividendPaymentRevision).where(DividendPaymentRevision.payment_id == payment_id)
                           .order_by(DividendPaymentRevision.version.desc())))


@router.get('/{pid}/dividend-payments', response_model=DividendPaymentReport, response_model_exclude_unset=True)
def received_dividends(pid: str, start: date, end: date = Query(default_factory=date.today),
                       include_duplicates: bool = False, db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    interval(start, end)
    query = active_dividend_payments().where(DividendPayment.payment_date.between(start, end))
    if pid != 'aggregated':
        query = query.where(DividendPayment.portfolio_id == pid)
    entries = db.execute(query.add_columns(DividendLink.event).outerjoin(DividendLink, DividendLink.payment_id == DividendPayment.id)
                         .order_by(DividendPayment.payment_date.desc(), DividendPayment.id)).all()
    amounts = [{'date': row.payment_date.isoformat(), 'currency': row.currency,
                'gross_estimate': str(row.received_amount)} for row, _ in entries]
    encoded = [jsonable_encoder(row, custom_encoder={Decimal: str}) for row, _ in entries]
    for payment, (_, event) in zip(encoded, entries):
        if event and event.get('date'):
            payment['reconciled_ex_date'] = event['date']
    months = defaultdict(list)
    for row in encoded:
        months[row['payment_date'][:7]].append(row)
    extra = {}
    if include_duplicates:
        extra['duplicates'], extra['duplicates_truncated'] = payment_duplicates(encoded)
    return jsonable_encoder({'data': encoded, 'monthly': monthly_dividends(amounts), **extra,
        'totals': dividend_totals(amounts, 'gross_estimate'), 'amounts': payment_amounts(encoded),
        'monthly_amounts': {month: payment_amounts(items) for month, items in months.items()}},
        custom_encoder={Decimal: str})
