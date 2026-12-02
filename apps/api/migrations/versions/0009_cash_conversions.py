"""Atomic transfers between cash currencies."""
from alembic import op
import sqlalchemy as sa

revision = '0009'
down_revision = '0008'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('cash_conversions',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('date', sa.Date(), nullable=False),
        sa.Column('from_portfolio_id', sa.String(), sa.ForeignKey('portfolios.id'), nullable=False),
        sa.Column('to_portfolio_id', sa.String(), sa.ForeignKey('portfolios.id'), nullable=False),
        sa.Column('from_currency', sa.String(3), nullable=False),
        sa.Column('to_currency', sa.String(3), nullable=False),
        sa.Column('from_amount', sa.Numeric(24, 8), nullable=False),
        sa.Column('to_amount', sa.Numeric(24, 8), nullable=False),
        sa.Column('fee', sa.Numeric(24, 8), nullable=False),
        sa.CheckConstraint('from_currency <> to_currency', name='conversion_distinct_currencies'),
        sa.CheckConstraint('from_portfolio_id <> to_portfolio_id', name='conversion_distinct_accounts'),
        sa.CheckConstraint('from_amount > 0 AND to_amount > 0 AND fee >= 0', name='conversion_positive_amounts'))
    op.create_index('conversion_from_date', 'cash_conversions', ['from_portfolio_id', 'date'])
    op.create_index('conversion_to_date', 'cash_conversions', ['to_portfolio_id', 'date'])


def downgrade():
    op.drop_table('cash_conversions')
