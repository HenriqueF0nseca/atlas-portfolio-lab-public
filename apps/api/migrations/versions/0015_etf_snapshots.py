"""Persist ETF compositions as observed on each date."""
from alembic import op
import sqlalchemy as sa

revision = '0015'
down_revision = '0014'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'etf_snapshots',
        sa.Column('instrument_id', sa.String(), sa.ForeignKey('instruments.id'), primary_key=True),
        sa.Column('observed_on', sa.Date(), primary_key=True),
        sa.Column('fetched_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('profile', sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table('etf_snapshots')
