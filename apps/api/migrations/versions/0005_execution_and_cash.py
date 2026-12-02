"""Execution timestamps and the manual cash ledger."""
from alembic import op
import sqlalchemy as sa

revision = '0005'
down_revision = '0004'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('transactions', sa.Column('executed_at', sa.DateTime(timezone=True)))
    op.create_table('cash_entries',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('date', sa.Date(), nullable=False),
        sa.Column('kind', sa.String(), nullable=False),
        sa.Column('amount', sa.Numeric(24, 8), nullable=False),
        sa.Column('currency', sa.String(3), nullable=False),
        sa.Column('from_portfolio_id', sa.String(), sa.ForeignKey('portfolios.id')),
        sa.Column('to_portfolio_id', sa.String(), sa.ForeignKey('portfolios.id')),
        sa.CheckConstraint('amount > 0', name='cash_amount_positive'),
        sa.CheckConstraint("(kind = 'DEPOSIT' AND from_portfolio_id IS NULL AND to_portfolio_id IS NOT NULL) OR "
                           "(kind = 'WITHDRAWAL' AND from_portfolio_id IS NOT NULL AND to_portfolio_id IS NULL) OR "
                           "(kind = 'TRANSFER' AND from_portfolio_id IS NOT NULL AND to_portfolio_id IS NOT NULL "
                           "AND from_portfolio_id <> to_portfolio_id)", name='cash_entry_accounts'))
    op.create_index('cash_from_date', 'cash_entries', ['from_portfolio_id', 'date'])
    op.create_index('cash_to_date', 'cash_entries', ['to_portfolio_id', 'date'])


def downgrade():
    op.drop_table('cash_entries')
    op.drop_column('transactions', 'executed_at')
