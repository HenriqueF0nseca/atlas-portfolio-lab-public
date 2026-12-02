from sqlalchemy import select
from .corporate_actions import split_disposal
from .db import ListingRename, SplitSettlement, Transaction
from .listing_history import ListingHistory


def trades(db, pid='demo'):
    query = select(Transaction).where(Transaction.voided_at.is_(None))
    if pid != 'aggregated':
        query = query.where(Transaction.portfolio_id == pid)
    return list(db.scalars(query.order_by(Transaction.date, Transaction.id)))


def split_settlements(db, pid, start=None, end=None):
    query = select(SplitSettlement)
    if pid != 'aggregated':
        query = query.where(SplitSettlement.portfolio_id == pid)
    if start:
        query = query.where(SplitSettlement.payment_date >= start)
    if end:
        query = query.where(SplitSettlement.payment_date <= end)
    return list(db.scalars(query.order_by(SplitSettlement.payment_date.desc(), SplitSettlement.id)))


def listing_history(db):
    return ListingHistory(list(db.scalars(select(ListingRename))))


def valuation_trades(db, pid):
    return listing_history(db).ledger(trades(db, pid) + [split_disposal(row) for row in split_settlements(db, pid)])
