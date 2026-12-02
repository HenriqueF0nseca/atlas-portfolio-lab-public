"""Keep annulled transactions with their audit history."""
import sqlalchemy as sa
from alembic import op

revision = '0028'
down_revision = '0027'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('transactions', sa.Column('voided_at', sa.DateTime(timezone=True), nullable=True))


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE transactions IN ACCESS EXCLUSIVE MODE'))
    if connection.execute(sa.text('SELECT 1 FROM transactions WHERE voided_at IS NOT NULL LIMIT 1')).scalar():
        raise RuntimeError('O downgrade reativaria operações anuladas.')
    op.drop_column('transactions', 'voided_at')
