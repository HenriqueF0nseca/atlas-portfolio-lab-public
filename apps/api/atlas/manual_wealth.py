from collections import defaultdict
from datetime import date
from decimal import Decimal
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, Field, StringConstraints
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from .db import ManualAsset, ManualValuation
from .dependencies import db_session


router = APIRouter(prefix='/api/v1/manual-wealth', tags=['Wealth'])


class NewAsset(BaseModel):
    id: UUID
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]
    kind: Literal['real_estate', 'private_asset', 'custom_asset', 'liability']
    currency: str = Field(pattern=r'^[A-Z]{3}$')


class NewValuation(BaseModel):
    amount: Decimal = Field(ge=0, max_digits=24, decimal_places=8)


@router.post('/assets', status_code=201)
def create_asset(body: NewAsset, db: Session = Depends(db_session)):
    fields = body.model_dump(exclude={'id'})
    identifier = str(body.id)
    db.execute(insert(ManualAsset).values(id=identifier, **fields).on_conflict_do_nothing())
    asset = db.get(ManualAsset, identifier)
    if any(getattr(asset, key) != value for key, value in fields.items()):
        raise HTTPException(409, 'Esta referência já corresponde a outro ativo.')
    db.commit()
    return {'id': identifier, **fields}


@router.put('/assets/{identifier}/valuations/{day}')
def record_valuation(identifier: UUID, day: date, body: NewValuation, db: Session = Depends(db_session)):
    if day > date.today():
        raise HTTPException(422, 'A data da avaliação não pode ser futura.')
    asset_id = str(identifier)
    if db.get(ManualAsset, asset_id) is None:
        raise HTTPException(404, 'Ativo inexistente.')
    write = insert(ManualValuation).values(asset_id=asset_id, date=day, amount=body.amount)
    db.execute(write.on_conflict_do_update(index_elements=['asset_id', 'date'], set_={'amount': write.excluded.amount}))
    db.commit()
    return {'date': day, 'amount': str(body.amount), 'source': 'manual'}


@router.get('')
def wealth(as_of: date = Query(default_factory=date.today), db: Session = Depends(db_session)):
    if as_of > date.today():
        raise HTTPException(422, 'A data da avaliação não pode ser futura.')
    latest = (select(ManualValuation.asset_id, ManualValuation.amount, ManualValuation.date)
              .where(ManualValuation.date <= as_of).distinct(ManualValuation.asset_id)
              .order_by(ManualValuation.asset_id, ManualValuation.date.desc()).subquery())
    records = db.execute(select(ManualAsset, latest.c.date, latest.c.amount)
                         .outerjoin(latest, latest.c.asset_id == ManualAsset.id).order_by(ManualAsset.name, ManualAsset.id))
    assets = []
    totals = defaultdict(lambda: {'assets': Decimal(0), 'liabilities': Decimal(0), 'missing': 0})
    for asset, day, amount in records:
        value = None if amount is None else {'date': day, 'amount': amount, 'source': 'manual'}
        assets.append({'id': asset.id, 'name': asset.name, 'kind': asset.kind, 'currency': asset.currency, 'valuation': value})
        group = totals[asset.currency]
        if amount is None:
            group['missing'] += 1
        else:
            group['liabilities' if asset.kind == 'liability' else 'assets'] += amount
    for group in totals.values():
        group['net'] = None if group['missing'] else group['assets'] - group['liabilities']
    return jsonable_encoder({'as_of': as_of, 'assets': assets, 'totals': dict(totals)}, custom_encoder={Decimal: str})
