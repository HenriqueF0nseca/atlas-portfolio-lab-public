"""Explicit order for operations recorded on the same day."""
from alembic import op
import sqlalchemy as sa

revision = '0013'
down_revision = '0012'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('transactions', sa.Column('day_order', sa.Integer()))
    op.create_check_constraint('trade_day_order_positive', 'transactions', 'day_order > 0')


def downgrade():
    op.drop_constraint('trade_day_order_positive', 'transactions')
    op.drop_column('transactions', 'day_order')
