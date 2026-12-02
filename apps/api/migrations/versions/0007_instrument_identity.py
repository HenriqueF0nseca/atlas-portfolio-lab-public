"""Persist optional listing identity published by the provider."""
from alembic import op
import sqlalchemy as sa

revision = '0007'
down_revision = '0006'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('instruments', sa.Column('isin', sa.String(12)))
    op.add_column('instruments', sa.Column('instrument_type', sa.String()))
    op.add_column('instruments', sa.Column('primary_listing', sa.Boolean()))
    op.create_index('instrument_isin', 'instruments', ['isin'])


def downgrade():
    op.drop_index('instrument_isin', table_name='instruments')
    op.drop_column('instruments', 'primary_listing')
    op.drop_column('instruments', 'instrument_type')
    op.drop_column('instruments', 'isin')
