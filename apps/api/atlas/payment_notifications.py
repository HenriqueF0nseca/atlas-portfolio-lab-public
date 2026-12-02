from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Path
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel
from sqlalchemy import func, literal, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .db import DividendPayment, PaymentNotification, PortfolioPreference
from .dependencies import db_session


router = APIRouter(prefix='/api/v1/notifications', tags=['Notifications'])


class NotificationPreference(BaseModel):
    payments: bool


def payments_enabled(db):
    return bool(db.scalar(select(PortfolioPreference.payment_notifications).where(PortfolioPreference.id == 1)))


@router.get('/preferences', response_model=NotificationPreference)
def preference(db: Session = Depends(db_session)):
    return {'payments': payments_enabled(db)}


@router.put('/preferences', response_model=NotificationPreference)
def save_preference(body: NotificationPreference, db: Session = Depends(db_session)):
    fields = {'payment_notifications': body.payments}
    db.execute(insert(PortfolioPreference).values(id=1, **fields).on_conflict_do_update(index_elements=['id'], set_=fields))
    db.commit()
    return body


@router.post('/refresh')
def refresh(db: Session = Depends(db_session)):
    enabled = db.scalar(select(PortfolioPreference.payment_notifications)
                        .where(PortfolioPreference.id == 1).with_for_update())
    if not enabled:
        return {'inserted': 0}
    today = date.today()
    payments = select(DividendPayment.id, DividendPayment.instrument_id, DividendPayment.payment_date,
                      DividendPayment.currency, DividendPayment.received_amount, literal(datetime.now(timezone.utc))).where(
        DividendPayment.voided_at.is_(None), DividendPayment.payment_date.between(today - timedelta(days=89), today))
    records = insert(PaymentNotification).from_select(
        ['payment_id', 'instrument_id', 'payment_date', 'currency', 'amount', 'created_at'], payments)
    written = records.on_conflict_do_nothing(index_elements=['payment_id']).returning(PaymentNotification.payment_id).cte()
    count = db.scalar(select(func.count()).select_from(written))
    db.commit()
    return {'inserted': count}


@router.get('')
def history(db: Session = Depends(db_session)):
    records = list(db.scalars(select(PaymentNotification).order_by(PaymentNotification.created_at.desc(),
                                                                 PaymentNotification.payment_date.desc(),
                                                                 PaymentNotification.payment_id).limit(100)))
    return jsonable_encoder({'data': records}, custom_encoder={Decimal: str})


@router.put('/{payment_id}/read', status_code=204)
def mark_read(payment_id: Annotated[str, Path(min_length=1, max_length=100)], db: Session = Depends(db_session)):
    record = db.execute(update(PaymentNotification).where(PaymentNotification.payment_id == payment_id,
              PaymentNotification.read_at.is_(None)).values(read_at=datetime.now(timezone.utc)))
    if not record.rowcount and db.get(PaymentNotification, payment_id) is None:
        raise HTTPException(404, 'Aviso inexistente.')
    db.commit()
