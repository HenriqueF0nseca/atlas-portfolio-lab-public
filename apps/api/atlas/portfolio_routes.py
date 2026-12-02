from datetime import datetime, timezone
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_serializer, field_validator
from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session as DBSession

from .db import Portfolio, PortfolioPreference
from .dependencies import db_session


router = APIRouter(prefix='/api/v1/portfolios', tags=['Accounts'])


class PortfolioAccount(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    name: str
    archived_at: datetime | None
    sort_order: int | None

    @field_serializer('archived_at')
    def serialize_archived_at(self, stamp):
        return stamp.isoformat() if stamp is not None else None


class NewPortfolio(BaseModel):
    name: str = Field(min_length=1, max_length=80)


class UpdatePortfolio(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    archived: bool | None = None


class PortfolioOrder(BaseModel):
    ids: list[str] = Field(min_length=1, max_length=1000)


class InitialAccount(BaseModel):
    account: str = Field(min_length=1, max_length=80)

DashboardCard = Literal['positions', 'sales', 'allocation', 'dividends', 'performance', 'transactions']
OVERVIEW_CARDS = ('allocation', 'dividends', 'performance')
DEFAULT_CARDS = ('positions', 'sales', *OVERVIEW_CARDS, 'transactions')


class DashboardPreferences(BaseModel):
    cards: list[DashboardCard] = Field(max_length=len(DEFAULT_CARDS))

    @field_validator('cards')
    @classmethod
    def unique_cards(cls, cards):
        if len(set(cards)) != len(cards):
            raise ValueError('Indique cada cartão uma vez.')
        return cards


SearchTerm = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class RecentSearch(BaseModel):
    term: SearchTerm


def sorted_portfolios(db):
    return list(db.scalars(select(Portfolio).order_by(Portfolio.archived_at.is_not(None),
                Portfolio.sort_order.asc().nulls_last(), Portfolio.name, Portfolio.id)))


@router.get('', response_model=list[PortfolioAccount])
def list_portfolios(db: DBSession = Depends(db_session)):
    return sorted_portfolios(db)


@router.put('/order', response_model=list[PortfolioAccount])
def save_portfolio_order(body: PortfolioOrder, db: DBSession = Depends(db_session)):
    if len(set(body.ids)) != len(body.ids):
        raise HTTPException(422, 'Indique cada conta uma vez.')
    active = {row.id: row for row in db.scalars(select(Portfolio).where(Portfolio.archived_at.is_(None))
                                              .order_by(Portfolio.id).with_for_update())}
    if set(body.ids) != active.keys():
        raise HTTPException(409, 'A lista de contas mudou. Atualize e tente novamente.')
    for index, identifier in enumerate(body.ids):
        active[identifier].sort_order = index
    db.commit()
    return sorted_portfolios(db)


@router.get('/preferences', response_model=InitialAccount)
def portfolio_preferences(db: DBSession = Depends(db_session)):
    saved = db.get(PortfolioPreference, 1)
    return {'account': saved.account_id if saved and saved.account_id else 'aggregated'}


@router.put('/preferences', response_model=InitialAccount)
def save_portfolio_preferences(body: InitialAccount, db: DBSession = Depends(db_session)):
    account_id = None if body.account == 'aggregated' else body.account
    if account_id:
        row = db.scalar(select(Portfolio).where(Portfolio.id == account_id).with_for_update())
        if not row or row.archived_at:
            raise HTTPException(422, 'Escolha uma conta ativa.')
    db.execute(insert(PortfolioPreference).values(id=1, account_id=account_id)
               .on_conflict_do_update(index_elements=['id'], set_={'account_id': account_id}))
    db.commit()
    return {'account': body.account}


@router.get('/preferences/dashboard', response_model=DashboardPreferences)
def dashboard_preferences(db: DBSession = Depends(db_session)):
    saved = db.get(PortfolioPreference, 1)
    if saved and saved.dashboard_panels is not None:
        return {'cards': saved.dashboard_panels}
    cards = saved.dashboard_cards if saved and saved.dashboard_cards is not None else OVERVIEW_CARDS
    return {'cards': ['positions', 'sales', *cards, 'transactions']}


@router.put('/preferences/dashboard', response_model=DashboardPreferences)
def save_dashboard_preferences(body: DashboardPreferences, db: DBSession = Depends(db_session)):
    preferences = {'dashboard_panels': body.cards,
                   'dashboard_cards': [card for card in body.cards if card in OVERVIEW_CARDS]}
    db.execute(insert(PortfolioPreference).values(id=1, **preferences)
               .on_conflict_do_update(index_elements=['id'], set_=preferences))
    db.commit()
    return body


@router.get('/preferences/recent-searches', response_model=list[str])
def recent_searches(db: DBSession = Depends(db_session)):
    return db.scalar(select(PortfolioPreference.recent_searches).where(PortfolioPreference.id == 1)) or []


@router.post('/preferences/recent-searches', response_model=list[str])
def remember_search(body: RecentSearch, db: DBSession = Depends(db_session)):
    db.execute(insert(PortfolioPreference).values(id=1).on_conflict_do_nothing(index_elements=['id']))
    preferences = db.get(PortfolioPreference, 1, with_for_update=True)
    previous = preferences.recent_searches or []
    searches = [body.term, *(term for term in previous if term.casefold() != body.term.casefold())][:8]
    preferences.recent_searches = searches
    db.commit()
    return searches


@router.delete('/preferences/recent-searches', status_code=204)
def clear_recent_searches(db: DBSession = Depends(db_session)):
    db.execute(update(PortfolioPreference).where(PortfolioPreference.id == 1).values(recent_searches=None))
    db.commit()


@router.post('', status_code=201, response_model=PortfolioAccount)
def create_portfolio(body: NewPortfolio, db: DBSession = Depends(db_session)):
    name = body.name.strip()
    if not name:
        raise HTTPException(422, 'Indique o nome da conta')
    row = Portfolio(id=str(uuid4()), name=name)
    db.add(row)
    db.commit()
    db.refresh(row)
    return row


@router.patch('/{pid}', response_model=PortfolioAccount)
def update_portfolio(pid: str, body: UpdatePortfolio, db: DBSession = Depends(db_session)):
    row = db.scalar(select(Portfolio).where(Portfolio.id == pid).with_for_update())
    if row is None:
        raise HTTPException(404, 'Carteira inexistente')
    if body.name is None and body.archived is None:
        raise HTTPException(422, 'Indique o nome ou o estado da conta.')
    if body.name is not None:
        name = body.name.strip()
        if not name:
            raise HTTPException(422, 'Indique o nome da conta.')
        row.name = name
    if body.archived is True and row.archived_at is None:
        row.archived_at = datetime.now(timezone.utc)
        db.execute(update(PortfolioPreference).where(PortfolioPreference.id == 1, PortfolioPreference.account_id == pid)
                   .values(account_id=None))
    elif body.archived is False:
        row.archived_at = None
    db.commit()
    db.refresh(row)
    return row
