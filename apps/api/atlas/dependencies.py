from datetime import date

from fastapi import HTTPException, Request
from sqlalchemy import select, text
from sqlalchemy.exc import OperationalError

from .db import Instrument, Portfolio, Session


def db_session(request: Request):
    writes = request.method in ('POST', 'PUT', 'PATCH', 'DELETE')
    with Session(expire_on_commit=writes) as db:
        if writes:
            db.execute(text("SET LOCAL lock_timeout = '1500ms'"))
        yield db


def portfolio(pid, db):
    if pid != 'aggregated' and not db.get(Portfolio, pid):
        raise HTTPException(404,'Carteira inexistente')


def interval(start,end):
    if start>end or end>date.today() or (end-start).days>3660:
        raise HTTPException(422,'Intervalo inválido (máximo 10 anos, sem datas futuras)')


def instrument(db, symbol):
    item=db.get(Instrument,symbol)
    if not item:
        raise HTTPException(404,'Instrumento não encontrado; selecione um resultado da pesquisa.')
    return item


def lock_transaction_account(db, pid):
    portfolio(pid, db)
    if pid == 'aggregated':
        raise HTTPException(422, 'Selecione uma conta para registar a transação')
    try:
        db.execute(select(Portfolio.id).where(Portfolio.id == pid).with_for_update(nowait=True))
    except OperationalError as error:
        if getattr(error.orig, 'sqlstate', None) != '55P03':
            raise
        raise HTTPException(409, 'A conta tem uma gravação em curso. Tente novamente.') from None
