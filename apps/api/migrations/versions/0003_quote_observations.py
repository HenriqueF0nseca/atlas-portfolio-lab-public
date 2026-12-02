"""Persist observed market quotes for charts when minute history is unavailable."""
from alembic import op
import sqlalchemy as sa

revision = '0003'
down_revision = '0002'

def upgrade():
    op.create_table('quote_observations',
                    sa.Column('instrument_id', sa.String(), primary_key=True),
                    sa.Column('stamp', sa.String(), primary_key=True),
                    sa.Column('price', sa.Numeric(24, 8), nullable=False))
    op.create_index('ix_quote_observations_stamp', 'quote_observations', ['stamp'])

def downgrade():
    op.drop_table('quote_observations')
