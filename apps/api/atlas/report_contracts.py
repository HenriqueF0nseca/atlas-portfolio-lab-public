from datetime import date, datetime
from decimal import Decimal
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer

CSV_RESPONSE = {200: {'content': {'text/csv': {'schema': {'type': 'string'}}}}}


class PositionValue(BaseModel):
    quantity: Decimal
    cost: Decimal
    currency: str
    average_cost: Decimal | None


class Period(BaseModel):
    requested_start: date
    requested_end: date
    covered_start: date | None
    covered_end: date | None


class MarketSeries(BaseModel):
    model_config = ConfigDict(extra='allow')
    instrument: str
    source: str
    stale: bool
    cached: bool = False
    fetched_at: str | None = None
    as_of: str | None = None
    warning: str | None = None


class FxObservation(BaseModel):
    pair: str
    date: date
    rate: Decimal
    forward_filled: bool


class DailyValue(BaseModel):
    model_config = ConfigDict(extra='allow')
    date: date
    value: Decimal
    currency: str
    forward_filled: bool
    observed_close: bool
    missing_sessions: list[str] = Field(default_factory=list)
    source_dates: list[date] = Field(default_factory=list)
    fx: FxObservation | None = None
    fx_rates: list[FxObservation] = Field(default_factory=list)


class HoldingValuation(BaseModel):
    model_config = ConfigDict(extra='allow')
    price: Decimal
    price_date: date
    price_forward_filled: bool
    local_value: Decimal
    local_currency: str
    value: Decimal
    currency: str
    fx: FxObservation | None


class ReturnIndex(BaseModel):
    model_config = ConfigDict(extra='allow')
    date: date
    factor: Decimal


class ValuationComponent(BaseModel):
    model_config = ConfigDict(extra='allow')
    date: date
    price: Decimal | None = None
    fx: Decimal | None = None
    movements: Decimal | None = None
    total: Decimal | None = None
    forward_filled: bool | None = None
    reason: str | None = None


class HistoryReport(BaseModel):
    data: list[DailyValue]
    source: str
    series: list[MarketSeries]
    period: Period
    positions: dict[str, Decimal] = Field(default_factory=dict)
    position_valuations: dict[str, HoldingValuation] = Field(default_factory=dict)
    open_position_gain: Decimal | None = None
    open_position_return: Decimal | None = None
    end_of_day_twr: Decimal | None = None
    end_of_day_twr_series: list[ReturnIndex] = Field(default_factory=list)
    valuation_components: list[ValuationComponent] = Field(default_factory=list)
    policy: str | None = None


class MissingValuation(BaseModel):
    instrument: str
    reason: str
    last_known_weight: Decimal | None


class SavedValuationReport(BaseModel):
    model_config = ConfigDict(from_attributes=True)
    currency: str
    as_of: date
    calculated_at: datetime
    value: Decimal
    source: str


class CoverageReport(BaseModel):
    as_of: date
    last_complete: date | None
    missing: list[MissingValuation]
    fx_error: str | None
    source: str
    stale: bool = False


class AssetContribution(BaseModel):
    price: Decimal
    fx: Decimal
    movements: Decimal
    dividends: Decimal
    total: Decimal


class ContributionReport(BaseModel):
    assets: dict[str, AssetContribution]
    known_total: Decimal
    observed_total: Decimal | None
    unattributed: Decimal | None
    missing_dates: list[date]
    carried_dates: list[date]
    unconverted_dividends: dict[str, Decimal]
    start: date = Field(alias='from')
    through: date
    currency: str
    source: str
    stale: bool


class CalendarReturn(BaseModel):
    value: Decimal | None = Field(alias='return')
    status: Literal['complete', 'partial', 'unavailable']
    start: date | None = Field(alias='from')
    through: date | None
    reasons: list[str]
    observations: int
    accumulated: Decimal | None


class MonthlyReturn(CalendarReturn):
    month: str


class AnnualReturn(CalendarReturn):
    year: str


class Drawdown(BaseModel):
    drawdown: Decimal
    peak: date | None
    trough: date | None
    recovered_at: date | None


class RiskSample(BaseModel):
    series: str
    samples: int
    minimum_samples: int
    start: date | None = Field(alias='from')
    through: date | None
    value: Decimal | None
    reason: str | None = None


class AnalyticsReport(BaseModel):
    monthly: list[MonthlyReturn]
    annual: list[AnnualReturn]
    drawdown: Drawdown | None
    volatility: RiskSample
    beta: RiskSample | None
    missing_dates: list[date]
    source: str
    currency: str
    reference: str | None
    reference_source: str | None = None
    reference_missing: list[date] = Field(default_factory=list)
    reference_error: str | None
    warning: str | None
    stale: bool


class TotalValuation(BaseModel):
    date: date
    value: Decimal
    cash: Decimal
    securities: Decimal
    forward_filled: bool = False
    observed_close: bool = False
    source_dates: list[date] = Field(default_factory=list)
    missing_sessions: list[str] = Field(default_factory=list)
    fx: FxObservation | None = None
    cash_fx: FxObservation | None = None
    fx_rates: list[FxObservation] = Field(default_factory=list)
    cash_fx_rates: list[FxObservation] = Field(default_factory=list)


class CashAccount(BaseModel):
    account: str
    currency: str


class ReturnCoverage(BaseModel):
    missing_openings: list[CashAccount]
    cash_from: date | None = None
    cash_cutoff_applied: bool = False
    fx_unavailable: str | None = None
    fx_carried_days: list[date] = Field(default_factory=list)


class PerformanceFlow(BaseModel):
    date: date
    amount: Decimal


class ReturnEstimate(BaseModel):
    rate: Decimal | None
    reason: str | None


class MoneyWeightedReturn(ReturnEstimate):
    flows: list[PerformanceFlow]


class TotalPerformanceReport(BaseModel):
    data: list[TotalValuation]
    source: str
    period: Period
    return_coverage: ReturnCoverage
    warning: str | None = None
    scope: Literal['total'] | None = None
    end_of_day_twr_series: list[ReturnIndex] = Field(default_factory=list)
    series: list[MarketSeries] = Field(default_factory=list)
    money_weighted: MoneyWeightedReturn | None = None
    simple_return: ReturnEstimate | None = None


class ProjectedDividend(BaseModel):
    instrument: str
    currency: str
    quantity: Decimal
    trailing_per_share: Decimal
    annual_estimate: Decimal
    quantity_as_of: date
    quantity_basis: Literal['current_position']
    source: str


class DividendProviderEvent(BaseModel):
    model_config = ConfigDict(extra='allow')
    instrument: str
    currency: str | None = None
    payment_date: date | None = None
    ex_date: date | None = None


class DividendIssuerNotice(BaseModel):
    instrument: str
    action: Literal['suspended', 'schedule_changed']
    published_on: date
    source_reference: str
    source_url: str
    cancelled_payment_date: date | None = None


class DividendScenarioYear(BaseModel):
    year: int
    totals: dict[str, Decimal]


class DividendScenario(BaseModel):
    years: int
    growth_percent: Decimal
    reinvestment_yield_percent: Decimal
    annual: list[DividendScenarioYear]
    excluded: dict[str, Literal['unavailable', 'incomplete', 'currency_change', 'distribution_cut',
                                'issuer_suspension', 'issuer_schedule_change']]


class DividendYield(BaseModel):
    instrument: str
    currency: str | None = None
    annual_estimate: Decimal | None = None
    cost: Decimal | None = None
    cost_currency: str | None = None
    market_value: Decimal | None = None
    market_currency: str | None = None
    market_date: date | None = None
    market_source: str | None = None
    market_stale: bool = False
    market_issue: str | None = None
    basis_issue: str | None = None
    yield_on_cost: Decimal | None = None
    current_yield: Decimal | None = None


class DividendGrowthRow(BaseModel):
    currency: str
    current_net: Decimal
    previous_net: Decimal
    growth: Decimal | None


class DividendGrowth(BaseModel):
    current_start: date
    current_end: date
    previous_start: date
    previous_end: date
    inception: date | None
    complete: bool
    rows: list[DividendGrowthRow]


class PersonalDividendMetrics(BaseModel):
    as_of: date
    yields: list[DividendYield]
    growth: DividendGrowth


class DividendObservationRevision(BaseModel):
    instrument: str
    date: date
    currency: str
    field: Literal['payment_date', 'amount_per_share']
    previous: str
    current: str
    observed_at: datetime


class DividendProjectionReport(BaseModel):
    data: list[ProjectedDividend]
    totals: dict[str, Decimal]
    period_start: date
    period_end: date
    source: str
    unavailable: list[str]
    forecast_from: date
    forecast_through: date
    incomplete: list[str]
    no_distributions: list[str]
    stale: bool
    scheduled: list[DividendProviderEvent]
    calendar_unavailable: list[str]
    special_events: list[DividendProviderEvent]
    revisions: list[DividendObservationRevision] = Field(default_factory=list)
    changes: list[DividendProviderEvent]
    issuer_notices: list[DividendIssuerNotice] = Field(default_factory=list)
    scenario: DividendScenario | None = None
    metrics: PersonalDividendMetrics | None = None


class ImportCounts(BaseModel):
    transactions: int
    payments: int


class ImportIssue(BaseModel):
    category: Literal['transactions', 'payments']
    line: int | None
    instrument: str | None = None
    field: str | None = None
    message: str


class ImportPositionImpact(BaseModel):
    instrument: str
    before: Decimal
    after: Decimal


class ImportPreviewReport(BaseModel):
    name: str
    ready: ImportCounts
    errors: list[ImportIssue]
    warnings: list[ImportIssue]
    duplicates: list[ImportIssue] = Field(default_factory=list)
    preview_token: str | None = None
    position_impact: list[ImportPositionImpact] = Field(default_factory=list)


class ImportReceipt(ImportCounts):
    id: str
    name: str | None


class ImportBatchView(ImportCounts):
    portfolio_id: str
    request_id: str
    imported_at: datetime
    reversed_at: datetime | None
    reversal_reason: str | None

    @field_serializer('imported_at', 'reversed_at')
    def timestamp(self, stamp):
        return stamp.isoformat() if stamp is not None else None


class ImportHistoryReport(BaseModel):
    data: list[ImportBatchView]
    more: bool


class ImportBatchEntry(BaseModel):
    id: str
    kind: Literal['transaction', 'dividend-payment']
    status: Literal['active', 'voided', 'unavailable']
    instrument: str | None = None
    operation_date: date | None = None
    currency: str | None = None
    version: int | None = None
    side: Literal['BUY', 'SELL'] | None = None


class ImportBatchEntries(BaseModel):
    data: list[ImportBatchEntry]


class ReversalPreview(ImportCounts):
    allowed: bool
    reasons: list[str]
    reversed_at: datetime | None

    @field_serializer('reversed_at')
    def timestamp(self, stamp):
        return stamp.isoformat() if stamp is not None else None


class ReversedRow(BaseModel):
    id: str
    kind: Literal['transaction', 'dividend-payment']
    status: Literal['voided']


class ReversalReceipt(BaseModel):
    reversed_at: datetime
    reason: str
    rows: list[ReversedRow]

    @field_serializer('reversed_at')
    def timestamp(self, stamp):
        return stamp.isoformat()
