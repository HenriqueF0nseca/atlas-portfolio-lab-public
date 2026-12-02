import asyncio
import logging
from bisect import bisect_right
from contextlib import contextmanager
from datetime import date, timedelta

from sqlalchemy import select, text

from .db import Session, Transaction, Watch, engine
from .provider import ProviderError

logger = logging.getLogger('uvicorn.error')
LEASE_ID = 729238901


@contextmanager
def refresh_lease(db_engine):
    with db_engine.begin() as connection:
        yield connection.execute(text('SELECT pg_try_advisory_xact_lock(:key)'), {'key': LEASE_ID}).scalar_one()


def refresh_symbols(db):
    watched = select(Watch.instrument_id)
    traded = select(Transaction.instrument_id).where(Transaction.voided_at.is_(None))
    return list(db.scalars(watched.union(traded).order_by('instrument_id')))


class MarketRefresh:
    def __init__(self, security, currencies, *, batch_size=8):
        self.security = security
        self.currencies = currencies
        self.batch_size = batch_size
        self.cursor = ''

    async def run_cycle(self, day):
        result = {'attempted': 0, 'completed': 0, 'failed': 0}
        start, end = day - timedelta(days=8), day - timedelta(days=1)
        with refresh_lease(engine) as acquired:
            if not acquired:
                return result
            with Session() as db:
                symbols = refresh_symbols(db) if self.security else []
                offset = bisect_right(symbols, self.cursor)
                batch = symbols[offset:offset + self.batch_size]
                self.cursor = batch[-1] if batch and offset + len(batch) < len(symbols) else ''
                operations = [(self.security, (symbol, start, end)) for symbol in batch]
                operations.extend((callback, (start, end)) for callback in self.currencies)
                for fetch, args in operations:
                    result['attempted'] += 1
                    try:
                        complete = await fetch(db, *args)
                    except ProviderError:
                        db.rollback()
                        complete = False
                    result['failed' if complete is False else 'completed'] += 1
        return result

    async def run(self, interval):
        failures = 0
        while True:
            try:
                outcome = await self.run_cycle(date.today())
                logger.info('Mercado: atualização periódica %s', outcome)
                failed = outcome['attempted'] and not outcome['completed']
            except Exception:
                logger.warning('Mercado: atualização periódica indisponível.')
                failed = True
            failures = min(failures + 1, 2) if failed else 0
            await asyncio.sleep(interval * 2 ** failures)
