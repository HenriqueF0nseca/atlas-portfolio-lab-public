"""Preserve import receipts and dividend audit history after reversal."""
import sqlalchemy as sa
from alembic import op

revision = '0029'
down_revision = '0028'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('dividend_payments', sa.Column('voided_at', sa.DateTime(timezone=True)))
    op.add_column('import_batches', sa.Column('reversed_at', sa.DateTime(timezone=True)))
    op.add_column('import_batches', sa.Column('reversal_reason', sa.String(240)))


def downgrade():
    connection = op.get_bind()
    connection.execute(sa.text('LOCK TABLE import_batches, dividend_payments IN ACCESS EXCLUSIVE MODE'))
    applied = connection.execute(sa.text(
        'SELECT EXISTS (SELECT 1 FROM import_batches WHERE reversed_at IS NOT NULL) '
        'OR EXISTS (SELECT 1 FROM dividend_payments WHERE voided_at IS NOT NULL)'
    )).scalar()
    if applied:
        raise RuntimeError('O downgrade removeria reversões de lotes já registadas.')
    op.drop_column('import_batches', 'reversal_reason')
    op.drop_column('import_batches', 'reversed_at')
    op.drop_column('dividend_payments', 'voided_at')
