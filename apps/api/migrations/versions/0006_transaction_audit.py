"""Audit manual trade revisions and preserve their original receipts."""
from alembic import op
import sqlalchemy as sa

revision = '0006'
down_revision = '0005'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('transactions', sa.Column('version', sa.Integer(), nullable=False, server_default='1'))
    op.create_table('transaction_revisions',
        sa.Column('transaction_id', sa.String(), sa.ForeignKey('transactions.id'), primary_key=True),
        sa.Column('version', sa.Integer(), primary_key=True),
        sa.Column('changed_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('reason', sa.String(240), nullable=False),
        sa.Column('previous', sa.JSON(), nullable=False),
        sa.Column('updated', sa.JSON(), nullable=False))
    op.create_table('transaction_receipts',
        sa.Column('transaction_id', sa.String(), sa.ForeignKey('transactions.id'), primary_key=True),
        sa.Column('payload', sa.JSON(), nullable=False),
        sa.Column('response', sa.JSON(), nullable=False))


def downgrade():
    op.drop_table('transaction_receipts')
    op.drop_table('transaction_revisions')
    op.drop_column('transactions', 'version')
