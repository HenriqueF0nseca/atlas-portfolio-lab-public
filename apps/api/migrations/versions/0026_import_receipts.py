"""Keep import receipts for retries after a committed response is lost."""
from alembic import op
import sqlalchemy as sa

revision = '0026'
down_revision = '0025'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('import_batches', sa.Column('request_digest', sa.String(64), nullable=True))
    op.add_column('import_batches', sa.Column('initial_name', sa.String(80), nullable=True))


def downgrade():
    op.drop_column('import_batches', 'initial_name')
    op.drop_column('import_batches', 'request_digest')
