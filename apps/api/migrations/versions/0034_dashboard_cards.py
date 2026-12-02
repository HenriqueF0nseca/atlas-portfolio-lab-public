"""Remember the dashboard card order inside each workspace."""
import sqlalchemy as sa
from alembic import op

revision = '0034'
down_revision = '0033'


def upgrade():
    op.add_column('portfolio_preferences', sa.Column('dashboard_cards', sa.JSON(), nullable=True))


def downgrade():
    op.drop_column('portfolio_preferences', 'dashboard_cards')
