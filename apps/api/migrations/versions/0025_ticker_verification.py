"""Record the provider verification time for confirmed ticker changes."""
from alembic import op
import sqlalchemy as sa

revision = '0025'
down_revision = '0024'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('listing_renames', sa.Column('checked_at', sa.DateTime(timezone=True), nullable=True))


def downgrade():
    op.drop_column('listing_renames', 'checked_at')
