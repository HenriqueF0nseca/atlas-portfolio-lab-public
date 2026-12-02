from collections import defaultdict
from dataclasses import dataclass
from datetime import date, timedelta
from decimal import Decimal
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


class NewCashEntry(BaseModel):
    request_id: UUID
    date: date
    kind: Literal['DEPOSIT', 'WITHDRAWAL', 'TRANSFER']
    amount: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    from_portfolio_id: str | None = Field(default=None, min_length=1, max_length=80)
    to_portfolio_id: str | None = Field(default=None, min_length=1, max_length=80)

    @model_validator(mode='after')
    def validate_accounts(self):
        origin, destination = self.from_portfolio_id, self.to_portfolio_id
        valid = (self.kind == 'DEPOSIT' and origin is None and destination is not None or
                 self.kind == 'WITHDRAWAL' and origin is not None and destination is None or
                 self.kind == 'TRANSFER' and origin is not None and destination is not None and origin != destination)
        if not valid or 'aggregated' in (origin, destination):
            raise ValueError('Indique contas concretas válidas para este tipo de movimento.')
        if self.date > date.today():
            raise ValueError('A data do movimento não pode ser futura.')
        return self


class NewCashCheckpoint(BaseModel):
    request_id: UUID
    kind: Literal['OPENING', 'STATEMENT']
    date: date
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    amount: Decimal = Field(max_digits=24, decimal_places=8)

    @model_validator(mode='after')
    def validate_date(self):
        if self.date > date.today():
            raise ValueError('A data do saldo não pode ser futura.')
        return self


class CashEntryCorrection(BaseModel):
    version: int = Field(ge=1)
    date: date
    amount: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')

    @model_validator(mode='after')
    def validate_date(self):
        if self.date > date.today():
            raise ValueError('A data do movimento não pode ser futura.')
        return self


class NewCashConversion(BaseModel):
    request_id: UUID
    date: date
    from_portfolio_id: str = Field(min_length=1, max_length=80)
    to_portfolio_id: str = Field(min_length=1, max_length=80)
    from_currency: str = Field(pattern=r'^[A-Z]{3}$')
    to_currency: str = Field(pattern=r'^[A-Z]{3}$')
    from_amount: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    to_amount: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    fee: Decimal = Field(default=Decimal(0), ge=0, max_digits=24, decimal_places=8)

    @model_validator(mode='after')
    def validate_conversion(self):
        if 'aggregated' in (self.from_portfolio_id, self.to_portfolio_id) or self.from_portfolio_id == self.to_portfolio_id:
            raise ValueError('Escolha duas contas concretas diferentes.')
        if self.from_currency == self.to_currency:
            raise ValueError('Escolha moedas diferentes para a conversão.')
        if self.date > date.today():
            raise ValueError('A data da conversão não pode ser futura.')
        return self


class CashConversionReversal(BaseModel):
    request_id: UUID
    date: date
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')


CashKind = Literal['BUY', 'SELL', 'FEE', 'DIVIDEND', 'DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'CONVERSION',
                   'CONVERSION_REVERSAL', 'SPLIT_SETTLEMENT']


@dataclass(frozen=True)
class CashMovement:
    key: tuple[str, str]
    day: date
    amount: Decimal
    kind: CashKind
    source_id: str | None
    instrument_id: str | None


def cash_movements(trades, payments, entries, conversions=(), settlements=()):
    def movement(account, currency, day, amount, kind, row):
        return CashMovement((account, currency), day, amount, kind, getattr(row, 'id', None),
                            getattr(row, 'instrument_id', None))

    for trade in trades:
        gross = trade.quantity * trade.price
        yield movement(trade.portfolio_id, trade.currency, trade.date,
                       gross if trade.side == 'SELL' else -gross, trade.side, trade)
        if trade.fees:
            yield movement(trade.portfolio_id, getattr(trade, 'fee_currency', None) or trade.currency,
                           trade.date, -trade.fees, 'FEE', trade)
    for payment in payments:
        yield movement(payment.portfolio_id, payment.currency, payment.payment_date, payment.received_amount, 'DIVIDEND', payment)
    for entry in entries:
        kind = getattr(entry, 'kind', 'TRANSFER' if entry.from_portfolio_id and entry.to_portfolio_id else
                       'WITHDRAWAL' if entry.from_portfolio_id else 'DEPOSIT')
        if entry.from_portfolio_id:
            yield movement(entry.from_portfolio_id, entry.currency, entry.date, -entry.amount, kind, entry)
        if entry.to_portfolio_id:
            yield movement(entry.to_portfolio_id, entry.currency, entry.date, entry.amount, kind, entry)
    for conversion in conversions:
        debit = conversion.from_amount + conversion.fee
        yield movement(conversion.from_portfolio_id, conversion.from_currency, conversion.date, -debit, 'CONVERSION', conversion)
        yield movement(conversion.to_portfolio_id, conversion.to_currency, conversion.date, conversion.to_amount, 'CONVERSION', conversion)
        reversal_date = getattr(conversion, 'reversal_date', None)
        if reversal_date:
            yield CashMovement((conversion.from_portfolio_id, conversion.from_currency), reversal_date,
                               debit, 'CONVERSION_REVERSAL', conversion.reversal_id, None)
            yield CashMovement((conversion.to_portfolio_id, conversion.to_currency), reversal_date,
                               -conversion.to_amount, 'CONVERSION_REVERSAL', conversion.reversal_id, None)
    for settlement in settlements:
        yield movement(settlement.portfolio_id, settlement.currency, settlement.payment_date, settlement.amount,
                       'SPLIT_SETTLEMENT', settlement)


def cash_legs(trades, payments, entries, conversions=(), settlements=()):
    for movement in cash_movements(trades, payments, entries, conversions, settlements):
        yield movement.key, movement.day, movement.amount


def cash_balance_summary(checkpoints, trades, payments, entries, as_of, conversions=(), settlements=()):
    groups = defaultdict(list)
    for key, day, amount in cash_legs(trades, payments, entries, conversions, settlements):
        groups[key].append((day, amount))
    openings, statements = {}, defaultdict(list)
    for row in checkpoints:
        key = row.portfolio_id, row.currency
        if row.kind == 'OPENING':
            openings[key] = row
        else:
            statements[key].append(row)

    balances, comparisons = [], []
    for account, currency in sorted(groups.keys() | openings.keys() | statements.keys()):
        key = account, currency
        opening = openings.get(key)
        movements = groups[key]
        base = {'portfolio_id': account, 'currency': currency}
        if not opening or opening.date > as_of:
            balance_row = {**base, 'balance': None, 'opening_date': None, 'status': 'missing_opening'}
        else:
            balance = opening.amount + sum(amount for day, amount in movements if opening.date <= day <= as_of)
            balance_row = {**base, 'balance': balance, 'opening_date': opening.date, 'status': 'calculated'}
        last_matched = None
        for statement in sorted(statements[key], key=lambda row: row.date):
            if statement.date > as_of:
                continue
            comparison = {**base, 'date': statement.date, 'observed': statement.amount}
            if not opening or statement.date < opening.date:
                comparisons.append({**comparison, 'calculated': None, 'difference': None, 'review_from': None})
                continue
            expected = opening.amount + sum(amount for day, amount in movements if opening.date <= day <= statement.date)
            difference = statement.amount - expected
            review_start = (last_matched + timedelta(days=1)) if last_matched else opening.date
            comparisons.append({**comparison, 'calculated': expected, 'difference': difference,
                                'review_from': review_start if difference else None})
            if not difference:
                last_matched = statement.date
        balances.append({**balance_row, 'last_reconciled_date': last_matched})
    return {'data': balances, 'statements': comparisons, 'as_of': as_of}
