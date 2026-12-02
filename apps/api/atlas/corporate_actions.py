from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from uuid import UUID

from pydantic import BaseModel, Field, model_validator


class NewSplitSettlement(BaseModel):
    request_id: UUID
    instrument_id: str = Field(pattern=r'^[A-Za-z0-9^_.-]{1,80}$')
    split_date: date
    payment_date: date
    quantity: Decimal = Field(gt=0, lt=1, decimal_places=8)
    amount: Decimal = Field(gt=0, max_digits=24, decimal_places=8)
    currency: str = Field(pattern=r'^[A-Z]{3}$')
    reference: str = Field(min_length=1, max_length=160, pattern=r'\S')

    @model_validator(mode='after')
    def validate_dates(self):
        if not self.split_date <= self.payment_date <= date.today():
            raise ValueError('A data de pagamento deve ser igual ou posterior à data do split e até hoje.')
        return self


@dataclass(frozen=True)
class FractionDisposal:
    id: str
    portfolio_id: str
    instrument_id: str
    date: date
    quantity: Decimal
    currency: str
    amount: Decimal
    side: str = 'SELL'
    fees: Decimal = Decimal(0)
    executed_at = None

    @property
    def price(self):
        return self.amount / self.quantity


def split_disposal(row):
    return FractionDisposal(row.id, row.portfolio_id, row.instrument_id, row.split_date,
                            row.quantity, row.currency, row.amount)
