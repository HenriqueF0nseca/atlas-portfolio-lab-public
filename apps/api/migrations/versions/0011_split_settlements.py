"""Cash receipts for fractional shares disposed of by a confirmed reverse split."""
from alembic import op
import sqlalchemy as sa

revision = '0011'
down_revision = '0010'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('split_settlements',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('portfolio_id', sa.String(), sa.ForeignKey('portfolios.id'), nullable=False),
        sa.Column('instrument_id', sa.String(), sa.ForeignKey('instruments.id'), nullable=False),
        sa.Column('split_date', sa.Date(), nullable=False),
        sa.Column('payment_date', sa.Date(), nullable=False),
        sa.Column('quantity', sa.Numeric(24, 8), nullable=False),
        sa.Column('amount', sa.Numeric(24, 8), nullable=False),
        sa.Column('currency', sa.String(3), nullable=False),
        sa.Column('reference', sa.String(160), nullable=False),
        sa.UniqueConstraint('portfolio_id', 'instrument_id', 'split_date'),
        sa.CheckConstraint('quantity > 0 AND quantity < 1 AND amount > 0', name='positive_split_settlement'),
        sa.CheckConstraint('payment_date >= split_date', name='split_settlement_dates'))


def downgrade():
    op.drop_table('split_settlements')
