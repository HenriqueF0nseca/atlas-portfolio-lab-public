"""Load a deterministic synthetic fixture into a dedicated acceptance database."""
import argparse
from datetime import date, timedelta
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import insert, text

from atlas.db import CashCheckpoint, CashEntry, DividendPayment, Instrument, Portfolio, Session, Transaction


def require_acceptance_database(db):
    if not db.scalar(text('SELECT current_database()')).startswith('atlas_acceptance'):
        raise RuntimeError('Use a dedicated atlas_acceptance database.')


def load(rows: int = 12000):
    start = date(2021, 1, 4)
    usd, eur = 'acceptance-usd', 'acceptance-eur'
    stock, fund = 'ATLASTEST.US', 'ATLASTEST.XETRA'
    with Session.begin() as db:
        require_acceptance_database(db)
        if db.get(Portfolio, usd):
            return
        db.add_all([Portfolio(id=usd, name='Aceitação fictícia USD'), Portfolio(id=eur, name='Aceitação fictícia EUR')])
        db.add_all([
            Instrument(id=stock, name='Ação fictícia de aceitação', currency='USD', exchange='US', instrument_type='Common Stock'),
            Instrument(id=fund, name='ETF fictício de aceitação', currency='EUR', exchange='XETRA', instrument_type='ETF'),
        ])
        db.flush()
        db.execute(insert(Transaction), [
            {'id': f'acceptance-trade-{i:06}', 'portfolio_id': usd if i % 2 else eur,
             'instrument_id': stock if i % 2 else fund, 'date': start + timedelta(days=i % 1780),
             'currency': 'USD' if i % 2 else 'EUR', 'side': 'BUY', 'quantity': Decimal('0.12345678'),
             'price': Decimal('99.98765432'), 'fees': Decimal('0.01'), 'is_demo': True}
            for i in range(rows)
        ])
        db.execute(insert(DividendPayment), [
            {'id': f'acceptance-div-{i:06}', 'portfolio_id': usd if i % 2 else eur,
             'instrument_id': stock if i % 2 else fund, 'payment_date': start + timedelta(days=i % 1780),
             'currency': 'USD' if i % 2 else 'EUR', 'received_amount': Decimal('0.12345678'), 'origin': 'import'}
            for i in range(rows)
        ])
        db.execute(insert(CashEntry), [
            {'id': f'acceptance-cash-{i:06}', 'to_portfolio_id': usd if i % 2 else eur,
             'date': start + timedelta(days=i % 1780), 'kind': 'DEPOSIT', 'currency': 'USD' if i % 2 else 'EUR',
             'amount': Decimal('1.23456789')}
            for i in range(rows)
        ])
        db.add_all([CashCheckpoint(id='acceptance-opening-' + unit, portfolio_id=account, kind='OPENING',
                                   date=start, currency=unit, amount=Decimal('2000'))
                    for account, unit in ((usd, 'USD'), (eur, 'EUR'))])
        db.execute(text('ANALYZE'))


def order_case():
    account = 'acceptance-order-' + str(uuid4())
    with Session.begin() as db:
        require_acceptance_database(db)
        db.add(Portfolio(id=account, name='Ordem fictícia de aceitação'))
        db.flush()
        db.add_all([
            Transaction(id=account + '-' + side.lower(), portfolio_id=account, date=date(2026, 3, 2),
                        instrument_id='ATLASTEST.US', side=side, quantity=Decimal(quantity), price=Decimal('100'),
                        fees=Decimal(0), currency='USD')
            for side, quantity in [('BUY', '2'), ('SELL', '1')]
        ])
    return account


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--order-case', action='store_true')
    args = parser.parse_args()
    load()
    if args.order_case:
        print(order_case())
