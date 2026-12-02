"""Confirmed ticker changes linked by security identity."""
from alembic import op
import sqlalchemy as sa

revision = '0012'
down_revision = '0011'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'listing_renames',
        sa.Column('old_symbol', sa.String(), sa.ForeignKey('instruments.id'), primary_key=True),
        sa.Column('new_symbol', sa.String(), sa.ForeignKey('instruments.id'), nullable=False, unique=True),
        sa.Column('effective', sa.Date(), nullable=False),
        sa.Column('isin', sa.String(12), nullable=False),
        sa.Column('source', sa.String(), nullable=False),
        sa.CheckConstraint('old_symbol <> new_symbol', name='listing_rename_distinct_symbols'),
    )


def downgrade():
    op.drop_table('listing_renames')
