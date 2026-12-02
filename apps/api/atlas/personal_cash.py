from calendar import monthrange
from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID, uuid5

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import Boolean, Date, Numeric, String, delete, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Mapped, Session, mapped_column

from .db import Base
from .dependencies import db_session


router = APIRouter(prefix='/api/v1/personal-cash', tags=['Personal cash'])
Category = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=60)]
Currency = Annotated[str, Field(pattern=r'^[A-Z]{3}$')]
Amount = Annotated[Decimal, Field(gt=0, max_digits=24, decimal_places=8)]
Kind = Literal['income', 'expense']


class PersonalEntry(Base):
    __tablename__ = 'personal_cash_entries'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    day: Mapped[date] = mapped_column(Date)
    kind: Mapped[str] = mapped_column(String(7))
    category: Mapped[str] = mapped_column(String(60))
    currency: Mapped[str] = mapped_column(String(3))
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    repeat_monthly: Mapped[bool] = mapped_column(Boolean)
    repeat_source: Mapped[str | None] = mapped_column(String(36))
    voided: Mapped[bool] = mapped_column(Boolean)


class PersonalBudget(Base):
    __tablename__ = 'personal_cash_budgets'
    month: Mapped[date] = mapped_column(Date, primary_key=True)
    currency: Mapped[str] = mapped_column(String(3), primary_key=True)
    category: Mapped[str] = mapped_column(String(60), primary_key=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))


class EntryFields(BaseModel):
    day: date
    kind: Kind
    category: Category
    currency: Currency
    amount: Amount
    repeat_monthly: bool = False


class EntryInput(EntryFields):
    id: UUID


class EntryChanges(BaseModel):
    category: Category
    repeat_monthly: bool | None = None


class BudgetInput(BaseModel):
    month: date
    currency: Currency
    category: Category
    amount: Amount


def encode(value):
    return jsonable_encoder(value, custom_encoder={Decimal: str})


def public_entry(row):
    return {'id': row.id, 'day': row.day, 'kind': row.kind, 'category': row.category, 'currency': row.currency,
            'amount': row.amount, 'repeat_monthly': row.repeat_monthly, 'repeat_source': row.repeat_source}


def month_bounds(month):
    if month.day != 1:
        raise HTTPException(422, 'Escolhe o primeiro dia do mês.')
    return month, month.replace(day=monthrange(month.year, month.month)[1])


def today_month():
    return date.today().replace(day=1)


@router.get('')
def report(month: date = Query(default_factory=today_month), db: Session = Depends(db_session)):
    start, end = month_bounds(month)
    rows = db.scalars(select(PersonalEntry).where(PersonalEntry.day.between(start, end))
                      .order_by(PersonalEntry.day.desc(), PersonalEntry.id)).all()
    recorded_sources = {row.repeat_source for row in rows if row.repeat_source}
    active = [row for row in rows if not row.voided]
    recurring = db.scalars(select(PersonalEntry).where(PersonalEntry.repeat_monthly, ~PersonalEntry.voided,
                                                       PersonalEntry.day < start).order_by(PersonalEntry.id)).all()
    scheduled = [dict(public_entry(row), day=month.replace(day=min(row.day.day, end.day)))
                 for row in recurring if row.id not in recorded_sources]
    categories = defaultdict(Decimal)
    totals = defaultdict(lambda: {'income': Decimal(0), 'expense': Decimal(0)})
    for row in active:
        categories[row.currency, row.kind, row.category] += row.amount
        totals[row.currency][row.kind] += row.amount
    for values in totals.values():
        values['net'] = values['income'] - values['expense']
    budgets = []
    for row in db.scalars(select(PersonalBudget).where(PersonalBudget.month == month)
                          .order_by(PersonalBudget.currency, PersonalBudget.category)):
        spent = categories.get((row.currency, 'expense', row.category), Decimal(0))
        budgets.append({'category': row.category, 'currency': row.currency, 'amount': row.amount,
                        'spent': spent, 'remaining': row.amount - spent})
    return encode({'month': month, 'entries': [public_entry(row) for row in active], 'totals': dict(totals),
                   'categories': [{'currency': currency, 'kind': kind, 'category': category, 'amount': amount}
                                  for (currency, kind, category), amount in sorted(categories.items())],
                   'budgets': budgets, 'scheduled': scheduled})


@router.post('/entries', status_code=201)
def record(body: EntryInput, db: Session = Depends(db_session)):
    if body.day > date.today():
        raise HTTPException(422, 'A data do movimento tem de ser hoje ou anterior.')
    fields = body.model_dump(exclude={'id'})
    identifier = str(body.id)
    db.execute(insert(PersonalEntry).values(id=identifier, voided=False, **fields).on_conflict_do_nothing())
    row = db.get(PersonalEntry, identifier)
    if row.voided or row.repeat_source or any(getattr(row, field) != value for field, value in fields.items()):
        raise HTTPException(409, 'Esta referência já corresponde a outro movimento.')
    result = encode(public_entry(row))
    db.commit()
    return result


def active_entry(db, identifier):
    row = db.get(PersonalEntry, str(identifier), with_for_update=True)
    if not row or row.voided:
        raise HTTPException(404, 'Movimento não encontrado.')
    return row


@router.patch('/entries/{identifier}')
def edit(identifier: UUID, body: EntryChanges, db: Session = Depends(db_session)):
    row = active_entry(db, identifier)
    if body.repeat_monthly is not None:
        if row.repeat_source and body.repeat_monthly:
            raise HTTPException(422, 'A recorrência é definida no movimento de origem.')
        row.repeat_monthly = body.repeat_monthly
    row.category = body.category
    result = encode(public_entry(row))
    db.commit()
    return result


@router.delete('/entries/{identifier}', status_code=204)
def void(identifier: UUID, db: Session = Depends(db_session)):
    row = active_entry(db, identifier)
    row.voided = True
    db.commit()


@router.put('/recurrences/{identifier}/{month}')
def record_occurrence(identifier: UUID, month: date, db: Session = Depends(db_session)):
    start, end = month_bounds(month)
    source = active_entry(db, identifier)
    day = start.replace(day=min(source.day.day, end.day))
    if not source.repeat_monthly or source.day >= start or day > date.today():
        raise HTTPException(422, 'Ainda não existe uma ocorrência para registar neste mês.')
    occurrence = str(uuid5(identifier, month.isoformat()))
    fields = {key: getattr(source, key) for key in ('kind', 'category', 'currency', 'amount')}
    db.execute(insert(PersonalEntry).values(id=occurrence, day=day, repeat_source=source.id, voided=False,
                                          repeat_monthly=False, **fields).on_conflict_do_nothing())
    row = db.get(PersonalEntry, occurrence)
    if not row or row.voided or row.repeat_source != source.id:
        raise HTTPException(409, 'Esta ocorrência já foi tratada.')
    result = encode(public_entry(row))
    db.commit()
    return result


@router.put('/budgets')
def save_budget(body: BudgetInput, db: Session = Depends(db_session)):
    month_bounds(body.month)
    statement = insert(PersonalBudget).values(**body.model_dump())
    db.execute(statement.on_conflict_do_update(index_elements=['month', 'currency', 'category'],
                                              set_={'amount': statement.excluded.amount}))
    db.commit()
    return encode(body.model_dump())


@router.delete('/budgets', status_code=204)
def remove_budget(month: date, currency: Currency, category: Category, db: Session = Depends(db_session)):
    month_bounds(month)
    db.execute(delete(PersonalBudget).where(PersonalBudget.month == month, PersonalBudget.currency == currency,
                                           PersonalBudget.category == category))
    db.commit()
