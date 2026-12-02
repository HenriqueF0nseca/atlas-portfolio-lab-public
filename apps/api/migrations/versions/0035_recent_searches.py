"""Keep recent searches in their owner's workspace."""
import sqlalchemy as sa
from alembic import op

revision = '0035'
down_revision = '0034'


def upgrade():
    op.add_column('portfolio_preferences', sa.Column('recent_searches', sa.JSON(), nullable=True))


def downgrade():
    op.drop_column('portfolio_preferences', 'recent_searches')
