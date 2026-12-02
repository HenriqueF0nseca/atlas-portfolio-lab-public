"""Track received dividends independently of market estimates."""
from alembic import op
import sqlalchemy as sa

revision = '0004'
down_revision = '0003'


def upgrade():
    op.create_table(
        'dividend_payments',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('portfolio_id', sa.String(), sa.ForeignKey('portfolios.id'), nullable=False),
        sa.Column('instrument_id', sa.String(), sa.ForeignKey('instruments.id'), nullable=False),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('currency', sa.String(3), nullable=False),
        sa.Column('received_amount', sa.Numeric(24, 8), nullable=False),
        sa.Column('withheld_tax', sa.Numeric(24, 8)),
        sa.CheckConstraint('received_amount > 0 AND (withheld_tax IS NULL OR withheld_tax >= 0)'),
    )
    op.create_index('ix_dividend_payments_account_date', 'dividend_payments', ['portfolio_id', 'payment_date'])


def downgrade():
    op.drop_table('dividend_payments')
