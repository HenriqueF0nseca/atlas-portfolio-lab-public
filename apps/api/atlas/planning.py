from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter
from pydantic import BaseModel, Field

from .market_services import DailyCurrency


router = APIRouter(prefix='/api/v1/planning', tags=['Planning'])

Money = Annotated[Decimal, Field(ge=0, le=10**12, decimal_places=2)]
ReturnRate = Annotated[Decimal, Field(gt=-100, le=50, decimal_places=2)]
InflationRate = Annotated[Decimal, Field(ge=0, le=50, decimal_places=2)]


class PlanAssumptions(BaseModel):
    currency: DailyCurrency
    target: Annotated[Decimal, Field(gt=0, le=10**12, decimal_places=2)]
    initial: Money
    monthly: Money
    years: Annotated[int, Field(ge=1, le=50)]
    inflation_percent: InflationRate
    returns_percent: Annotated[list[ReturnRate], Field(min_length=3, max_length=3)]


class PlanYear(BaseModel):
    year: int
    nominal: Decimal
    real: Decimal


class PlanScenario(BaseModel):
    return_percent: Decimal
    first_target_month: int | None
    observations: list[PlanYear]


class PlanReport(BaseModel):
    assumptions: PlanAssumptions
    total_contributed: Decimal
    scenarios: list[PlanScenario]


@router.post('/scenarios', response_model=PlanReport)
def compute_plan(body: PlanAssumptions):
    horizon = body.years * 12
    month_exponent = Decimal(1) / 12
    monthly_inflation = (1 + body.inflation_percent / 100) ** month_exponent
    scenarios = []
    for rate in body.returns_percent:
        monthly_return = (1 + rate / 100) ** month_exponent
        nominal, deflator = body.initial, Decimal(1)
        goal_month = 0 if nominal >= body.target else None
        observations = [{'year': 0, 'nominal': nominal, 'real': nominal}]
        for month in range(1, horizon + 1):
            nominal = nominal * monthly_return + body.monthly
            deflator *= monthly_inflation
            real = nominal / deflator
            if goal_month is None and real >= body.target:
                goal_month = month
            if month % 12 == 0:
                observations.append({'year': month // 12, 'nominal': nominal, 'real': real})
        scenarios.append({'return_percent': rate, 'first_target_month': goal_month, 'observations': observations})
    return {'assumptions': body, 'total_contributed': body.initial + body.monthly * horizon, 'scenarios': scenarios}
