from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, field_serializer


class LedgerTransaction(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: str
    portfolio_id: str
    instrument_id: str
    date: date
    executed_at: datetime | None = None
    day_order: int | None = None
    side: Literal['BUY', 'SELL']
    quantity: Decimal
    price: Decimal
    fees: Decimal
    fee_currency: str | None = None
    fee_fx_date: date | None = None
    fee_fx_rate: Decimal | None = None
    currency: str
    is_demo: bool
    version: int
    voided_at: datetime | None = None
    import_source: str | None = None
    external_reference: str | None = None

    @field_serializer('executed_at', 'voided_at')
    def serialize_timestamp(self, stamp):
        return stamp.isoformat() if stamp is not None else None


class TransactionPage(BaseModel):
    data: list[LedgerTransaction]
    next_cursor: str | None


class DividendActivity(BaseModel):
    id: str
    kind: Literal['DIVIDEND']
    instrument_id: str
    date: date
    currency: str
    amount: Decimal
    withheld_tax: Decimal | None


class CashActivity(BaseModel):
    id: str
    kind: Literal['CASH']
    date: date
    currency: str
    amount: Decimal
    type: Literal['DEPOSIT', 'WITHDRAWAL', 'TRANSFER', 'CONVERSION', 'CONVERSION_REVERSAL', 'SPLIT_SETTLEMENT']
    direction: Literal['in', 'out', 'internal']
    counter_currency: str | None = None
    counter_amount: Decimal | None = None
    fee: Decimal | None = None
    instrument_id: str | None = None


class ActivityPage(BaseModel):
    data: list[LedgerTransaction | DividendActivity | CashActivity]
    next_cursor: str | None
