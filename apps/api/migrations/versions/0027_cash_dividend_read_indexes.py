"""Index aggregated cash and dividend range reads and account statement lookups."""
from alembic import op

revision = '0027'
down_revision = '0026'
branch_labels = None
depends_on = None

INDEXES = (
    ('ix_dividend_payments_date_id', 'dividend_payments', ['payment_date', 'id']),
    ('ix_dividend_payments_account_currency_date', 'dividend_payments', ['portfolio_id', 'currency', 'payment_date']),
    ('ix_cash_entries_date_id', 'cash_entries', ['date', 'id']),
    ('ix_cash_checkpoints_account_date', 'cash_checkpoints', ['portfolio_id', 'date']),
)


def upgrade():
    for name, table, columns in INDEXES:
        op.create_index(name, table, columns)


def downgrade():
    for name, table, _ in reversed(INDEXES):
        op.drop_index(name, table_name=table)
