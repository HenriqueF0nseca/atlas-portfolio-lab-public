"""Store the full dashboard order alongside the previous card preferences."""
import sqlalchemy as sa
from alembic import op

revision = '0036'
down_revision = '0035'


def upgrade():
    op.add_column('portfolio_preferences', sa.Column('dashboard_panels', sa.JSON(), nullable=True))


def downgrade():
    op.drop_column('portfolio_preferences', 'dashboard_panels')
