"""Record the most recent market-data checks for each provider and listing."""
import sqlalchemy as sa
from alembic import op

revision = '0032'
down_revision = '0031'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'market_provider_attempts',
        sa.Column('instrument_id', sa.String(), primary_key=True),
        sa.Column('source', sa.String(), primary_key=True),
        sa.Column('category', sa.String(), primary_key=True),
        sa.Column('outcome', sa.String(), nullable=False),
        sa.Column('checked_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('using_cache', sa.Boolean(), nullable=False),
        sa.Column('last_available_at', sa.DateTime(timezone=True)),
    )


def downgrade():
    op.drop_table('market_provider_attempts')
