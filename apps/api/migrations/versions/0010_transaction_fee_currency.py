"""Preserve the original currency and the dated FX rate of a trade fee."""
from alembic import op
import sqlalchemy as sa

revision = '0010'
down_revision = '0009'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('transactions', sa.Column('fee_currency', sa.String(3)))
    op.add_column('transactions', sa.Column('fee_fx_date', sa.Date()))
    op.add_column('transactions', sa.Column('fee_fx_rate', sa.Numeric(30, 16)))


def downgrade():
    op.drop_column('transactions', 'fee_fx_rate')
    op.drop_column('transactions', 'fee_fx_date')
    op.drop_column('transactions', 'fee_currency')
