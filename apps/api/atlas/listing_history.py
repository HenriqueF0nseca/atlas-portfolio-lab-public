from dataclasses import dataclass, replace
from datetime import date, timedelta

from pydantic import BaseModel, Field

from .corporate_actions import FractionDisposal


class NewListingRename(BaseModel):
    new_symbol: str = Field(pattern=r'^[A-Za-z0-9^_.-]{1,80}$')
    effective: date


@dataclass
class CanonicalTrade:
    trade: object
    instrument_id: str

    def __getattr__(self, name):
        return getattr(self.trade, name)


class ListingHistory:
    def __init__(self, renames):
        self.previous = {row.new_symbol: row for row in renames}
        self.next = {row.old_symbol: row for row in renames}

    def root(self, symbol):
        while symbol in self.previous:
            symbol = self.previous[symbol].old_symbol
        return symbol

    def active(self, symbol, day):
        symbol = self.root(symbol)
        while symbol in self.next and self.next[symbol].effective <= day:
            symbol = self.next[symbol].new_symbol
        return symbol

    def segments(self, symbol, start, end):
        symbol = self.active(symbol, start)
        while symbol in self.next and self.next[symbol].effective <= end:
            change = self.next[symbol]
            yield symbol, start, change.effective - timedelta(days=1)
            symbol, start = change.new_symbol, change.effective
        yield symbol, start, end

    def ledger(self, trades):
        result = []
        for item in trades:
            symbol = self.root(item.instrument_id)
            if symbol == item.instrument_id:
                result.append(item)
            elif isinstance(item, FractionDisposal):
                result.append(replace(item, instrument_id=symbol))
            else:
                result.append(CanonicalTrade(item, symbol))
        return result

    def on_date(self, values, day):
        return {self.active(symbol, day): value for symbol, value in values.items()}

    def can_link(self, old, new, effective):
        before = self.previous.get(old)
        after = self.next.get(new)
        return (old not in self.next and new not in self.previous and self.root(old) != self.root(new)
                and (not before or before.effective < effective)
                and (not after or after.effective > effective))
