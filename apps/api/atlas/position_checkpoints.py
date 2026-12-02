from bisect import bisect_right
from collections import OrderedDict, defaultdict
from dataclasses import dataclass
from itertools import takewhile
from threading import Lock

from . import engine
from .corporate_actions import FractionDisposal

MAX_ACCOUNTS = 8
MAX_CHECKPOINT_POSITIONS = 8192
MAX_CACHED_TRADES = 12000


def trade_input(trade):
    return (
        trade.id, trade.instrument_id, trade.side, trade.quantity, trade.price, trade.currency, trade.fees,
        getattr(trade, 'fee_currency', None), getattr(trade, 'fee_fx_rate', None),
        getattr(trade, 'day_order', None), getattr(trade, 'executed_at', None), isinstance(trade, FractionDisposal),
    )


@dataclass
class AccountCheckpoints:
    days: list
    inputs: dict
    positions: list

    def read(self, day):
        index = bisect_right(self.days, day)
        return self.positions[index - 1] if index else {}


class PositionCheckpoints:
    def __init__(self):
        self.accounts = OrderedDict()
        self.lock = Lock()

    def snapshots(self, ledger, start, end, *, splits=None):
        return engine.position_snapshots(ledger, start, end, splits=splits, reader=self.account_reader)

    def positions(self, ledger, as_of, *, splits=None):
        return next(self.snapshots(ledger, as_of, as_of, splits=splits))[1]

    def account_reader(self, account, ledger, end, splits):
        trades = [trade for trade in ledger if trade.date <= end]
        if len(trades) > MAX_CACHED_TRADES:
            return engine.account_position_reader(trades, end, splits=splits)
        symbols = {trade.instrument_id for trade in trades}
        daily_trades = defaultdict(list)
        daily_splits = defaultdict(list)
        for trade in trades:
            daily_trades[trade.date].append(trade_input(trade))
        for symbol in sorted(symbols):
            for day, ratio in splits.get(symbol, ()):
                if day <= end:
                    daily_splits[day].append((symbol, ratio))
        days = sorted(daily_trades.keys() | daily_splits.keys())
        if len(days) * len(symbols) > MAX_CHECKPOINT_POSITIONS:
            return engine.account_position_reader(trades, end, splits=splits)
        inputs = {day: (daily_trades[day], daily_splits[day]) for day in days}
        with self.lock:
            previous = self.accounts.get(account)
            if previous:
                self.accounts.move_to_end(account)
        prefix_length = 0
        if previous:
            prefix_length = sum(1 for _ in takewhile(
                lambda pair: pair[0] == pair[1] and inputs[pair[0]] == previous.inputs[pair[1]],
                zip(days, previous.days),
            ))
            if prefix_length == len(days) == bisect_right(previous.days, end):
                return previous.read

        positions = previous.positions[:prefix_length] if prefix_length else []
        checkpoint = (days[prefix_length - 1], positions[-1]) if prefix_length else None
        remaining = [trade for trade in trades if trade.date > checkpoint[0]] if checkpoint else trades
        replay = engine.account_position_reader(remaining, end, splits=splits, checkpoint=checkpoint)
        for day in days[prefix_length:]:
            positions.append({symbol: row.copy() for symbol, row in replay(day).items()})
        current = AccountCheckpoints(days, inputs, positions)
        with self.lock:
            self.accounts[account] = current
            self.accounts.move_to_end(account)
            if len(self.accounts) > MAX_ACCOUNTS:
                self.accounts.popitem(last=False)
        return current.read
