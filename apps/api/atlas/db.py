import os
from datetime import date, datetime
from decimal import Decimal
from sqlalchemy import create_engine, String, Numeric, Date, Boolean, JSON, DateTime, ForeignKey
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

class Base(DeclarativeBase):
    pass

class Instrument(Base):
    __tablename__ = 'instruments'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str]
    currency: Mapped[str]
    exchange: Mapped[str]
    isin: Mapped[str | None] = mapped_column(String(12))
    instrument_type: Mapped[str | None]
    primary_listing: Mapped[bool | None]


class MarketCloseCoverage(Base):
    __tablename__ = 'market_close_coverage'
    instrument_id: Mapped[str] = mapped_column(primary_key=True)
    source: Mapped[str] = mapped_column(primary_key=True)
    first_date: Mapped[date]
    last_date: Mapped[date]
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class MarketProviderAttempt(Base):
    __tablename__ = 'market_provider_attempts'
    instrument_id: Mapped[str] = mapped_column(primary_key=True)
    source: Mapped[str] = mapped_column(primary_key=True)
    category: Mapped[str] = mapped_column(primary_key=True)
    outcome: Mapped[str]
    checked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    using_cache: Mapped[bool]
    last_available_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

class Portfolio(Base):
    __tablename__ = 'portfolios'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    name: Mapped[str]
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    sort_order: Mapped[int | None]


class PortfolioPreference(Base):
    __tablename__ = 'portfolio_preferences'
    id: Mapped[int] = mapped_column(primary_key=True)
    account_id: Mapped[str | None]
    dashboard_cards: Mapped[list[str] | None] = mapped_column(JSON)
    dashboard_panels: Mapped[list[str] | None] = mapped_column(JSON)
    recent_searches: Mapped[list[str] | None] = mapped_column(JSON)
    payment_notifications: Mapped[bool | None]


class CsvImportFormat(Base):
    __tablename__ = 'csv_import_formats'
    signature: Mapped[str] = mapped_column(String(64), primary_key=True)
    column_count: Mapped[int]
    decimal: Mapped[str] = mapped_column(String(1))
    mapping: Mapped[dict] = mapped_column(JSON)


class ManualAsset(Base):
    __tablename__ = 'manual_assets'
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    name: Mapped[str] = mapped_column(String(100))
    kind: Mapped[str] = mapped_column(String(20))
    currency: Mapped[str] = mapped_column(String(3))


class ManualValuation(Base):
    __tablename__ = 'manual_valuations'
    asset_id: Mapped[str] = mapped_column(String(36), ForeignKey('manual_assets.id'), primary_key=True)
    date: Mapped[date] = mapped_column(Date, primary_key=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))


class ImportBatch(Base):
    __tablename__ = 'import_batches'
    portfolio_id: Mapped[str] = mapped_column(primary_key=True)
    request_id: Mapped[str] = mapped_column(primary_key=True)
    imported_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    transactions: Mapped[int]
    payments: Mapped[int]
    request_digest: Mapped[str | None] = mapped_column(String(64))
    initial_name: Mapped[str | None] = mapped_column(String(80))
    reversed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    reversal_reason: Mapped[str | None] = mapped_column(String(240))


class ListingRename(Base):
    __tablename__ = 'listing_renames'
    old_symbol: Mapped[str] = mapped_column(String, primary_key=True)
    new_symbol: Mapped[str]
    effective: Mapped[date] = mapped_column(Date)
    isin: Mapped[str] = mapped_column(String(12))
    source: Mapped[str]
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class EtfSnapshot(Base):
    __tablename__ = 'etf_snapshots'
    instrument_id: Mapped[str] = mapped_column(String, primary_key=True)
    observed_on: Mapped[date] = mapped_column(Date, primary_key=True)
    fetched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    profile: Mapped[dict] = mapped_column(JSON)

class Transaction(Base):
    __tablename__ = 'transactions'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    portfolio_id: Mapped[str]
    instrument_id: Mapped[str]
    date: Mapped[date] = mapped_column(Date)
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    day_order: Mapped[int | None]
    side: Mapped[str]
    quantity: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    price: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    fees: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    fee_currency: Mapped[str | None] = mapped_column(String(3))
    fee_fx_date: Mapped[date | None] = mapped_column(Date)
    fee_fx_rate: Mapped[Decimal | None] = mapped_column(Numeric(30, 16))
    currency: Mapped[str]
    is_demo: Mapped[bool] = mapped_column(Boolean, default=False)
    version: Mapped[int] = mapped_column(default=1)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    import_source: Mapped[str | None] = mapped_column(String(80))
    external_reference: Mapped[str | None] = mapped_column(String(120))


class TransactionRevision(Base):
    __tablename__ = 'transaction_revisions'
    transaction_id: Mapped[str] = mapped_column(String, primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str]
    previous: Mapped[dict] = mapped_column(JSON)
    updated: Mapped[dict] = mapped_column(JSON)


class TransactionReceipt(Base):
    __tablename__ = 'transaction_receipts'
    transaction_id: Mapped[str] = mapped_column(String, primary_key=True)
    payload: Mapped[dict] = mapped_column(JSON)
    response: Mapped[dict] = mapped_column(JSON)

class Cache(Base):
    __tablename__ = 'market_cache'
    key: Mapped[str] = mapped_column(String, primary_key=True)
    payload: Mapped[dict] = mapped_column(JSON)
    fetched_at: Mapped[str]


class SavedPortfolioValuation(Base):
    __tablename__ = 'saved_portfolio_valuations'
    portfolio_key: Mapped[str] = mapped_column(String, primary_key=True)
    currency: Mapped[str] = mapped_column(String(3), primary_key=True)
    as_of: Mapped[date]
    calculated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    value: Mapped[Decimal] = mapped_column(Numeric)
    source: Mapped[str]


class Watch(Base):
    __tablename__ = 'watchlist'
    instrument_id: Mapped[str] = mapped_column(String, primary_key=True)

class QuoteObservation(Base):
    __tablename__ = 'quote_observations'
    instrument_id: Mapped[str] = mapped_column(String, primary_key=True)
    stamp: Mapped[str] = mapped_column(String, primary_key=True)
    price: Mapped[Decimal] = mapped_column(Numeric(24, 8))

class DividendPayment(Base):
    __tablename__ = 'dividend_payments'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    portfolio_id: Mapped[str]
    instrument_id: Mapped[str]
    payment_date: Mapped[date] = mapped_column(Date)
    currency: Mapped[str]
    received_amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    withheld_tax: Mapped[Decimal | None] = mapped_column(Numeric(24, 8))
    origin: Mapped[str] = mapped_column(String(12), default='atlas')
    version: Mapped[int] = mapped_column(default=1)
    voided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    import_source: Mapped[str | None] = mapped_column(String(80))
    external_reference: Mapped[str | None] = mapped_column(String(120))


class PaymentNotification(Base):
    __tablename__ = 'payment_notifications'
    payment_id: Mapped[str] = mapped_column(primary_key=True)
    instrument_id: Mapped[str]
    payment_date: Mapped[date] = mapped_column(Date)
    currency: Mapped[str] = mapped_column(String(3))
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    read_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class DividendPaymentRevision(Base):
    __tablename__ = 'dividend_payment_revisions'
    payment_id: Mapped[str] = mapped_column(primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str]
    previous: Mapped[dict] = mapped_column(JSON)
    updated: Mapped[dict] = mapped_column(JSON)


class DividendLinkRevocation(Base):
    __tablename__ = 'dividend_link_revocations'
    id: Mapped[int] = mapped_column(primary_key=True)
    payment_id: Mapped[str]
    revoked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str]
    association: Mapped[dict] = mapped_column(JSON)


class DividendLink(Base):
    __tablename__ = 'dividend_links'
    payment_id: Mapped[str] = mapped_column(String, primary_key=True)
    event_key: Mapped[str] = mapped_column(String(64))
    event: Mapped[dict] = mapped_column(JSON)
    reviewer: Mapped[str] = mapped_column(String(80))
    matched_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class CashEntry(Base):
    __tablename__ = 'cash_entries'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    date: Mapped[date] = mapped_column(Date)
    kind: Mapped[str]
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    currency: Mapped[str]
    from_portfolio_id: Mapped[str | None]
    to_portfolio_id: Mapped[str | None]
    version: Mapped[int] = mapped_column(default=1)


class CashEntryRevision(Base):
    __tablename__ = 'cash_entry_revisions'
    entry_id: Mapped[str] = mapped_column(String, primary_key=True)
    version: Mapped[int] = mapped_column(primary_key=True)
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    reason: Mapped[str]
    previous: Mapped[dict] = mapped_column(JSON)
    updated: Mapped[dict] = mapped_column(JSON)


class CashCheckpoint(Base):
    __tablename__ = 'cash_checkpoints'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    portfolio_id: Mapped[str]
    kind: Mapped[str]
    date: Mapped[date] = mapped_column(Date)
    currency: Mapped[str]
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))


class CashConversion(Base):
    __tablename__ = 'cash_conversions'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    date: Mapped[date] = mapped_column(Date)
    from_portfolio_id: Mapped[str]
    to_portfolio_id: Mapped[str]
    from_currency: Mapped[str] = mapped_column(String(3))
    to_currency: Mapped[str] = mapped_column(String(3))
    from_amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    to_amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    fee: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    reversal_id: Mapped[str | None]
    reversal_date: Mapped[date | None] = mapped_column(Date)
    reversal_reason: Mapped[str | None] = mapped_column(String(240))


class SplitSettlement(Base):
    __tablename__ = 'split_settlements'
    id: Mapped[str] = mapped_column(String, primary_key=True)
    portfolio_id: Mapped[str]
    instrument_id: Mapped[str]
    split_date: Mapped[date] = mapped_column(Date)
    payment_date: Mapped[date] = mapped_column(Date)
    quantity: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    amount: Mapped[Decimal] = mapped_column(Numeric(24, 8))
    currency: Mapped[str] = mapped_column(String(3))
    reference: Mapped[str]

engine = create_engine(os.getenv('DATABASE_URL', 'postgresql+psycopg://atlas:atlas@localhost:5432/atlas'))
Session = sessionmaker(engine)

def seed():
    with Session.begin() as db:
        if not db.get(Portfolio, 'demo'):
            db.add(Portfolio(id='demo', name='Demonstração'))
            db.flush()
        if not db.get(Instrument, 'AMD.US'):
            db.add(Instrument(id='AMD.US', name='Advanced Micro Devices', currency='USD', exchange='US'))
        if not db.get(Transaction, 'demo-amd-20260102'):
            db.add(Transaction(id='demo-amd-20260102', portfolio_id='demo', instrument_id='AMD.US', date=date(2026,1,2), side='BUY', quantity=Decimal('1'), price=Decimal('223.47'), fees=Decimal('0'), currency='USD', is_demo=True))
