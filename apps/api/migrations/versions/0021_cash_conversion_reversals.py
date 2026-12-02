"""Keep dated reversals alongside the original conversion."""
from alembic import op
import sqlalchemy as sa

revision = '0021'
down_revision = '0020'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('cash_conversions', sa.Column('reversal_id', sa.String()))
    op.add_column('cash_conversions', sa.Column('reversal_date', sa.Date()))
    op.add_column('cash_conversions', sa.Column('reversal_reason', sa.String(240)))
    op.create_unique_constraint('cash_conversion_reversal_id', 'cash_conversions', ['reversal_id'])
    op.create_check_constraint('cash_conversion_reversal_complete', 'cash_conversions',
        '(reversal_id IS NULL AND reversal_date IS NULL AND reversal_reason IS NULL) OR '
        '(reversal_id IS NOT NULL AND reversal_date IS NOT NULL AND reversal_reason IS NOT NULL AND reversal_date >= date)')


def downgrade():
    op.drop_constraint('cash_conversion_reversal_complete', 'cash_conversions', type_='check')
    op.drop_constraint('cash_conversion_reversal_id', 'cash_conversions', type_='unique')
    op.drop_column('cash_conversions', 'reversal_reason')
    op.drop_column('cash_conversions', 'reversal_date')
    op.drop_column('cash_conversions', 'reversal_id')
