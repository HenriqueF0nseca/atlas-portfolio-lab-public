"""Persist payment corrections and revoked manual associations."""
from alembic import op
import sqlalchemy as sa

revision = '0023'
down_revision = '0022'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('dividend_payments', sa.Column('version', sa.Integer(), nullable=False, server_default='1'))
    op.create_table('dividend_payment_revisions',
                    sa.Column('payment_id', sa.String(), sa.ForeignKey('dividend_payments.id'), primary_key=True),
                    sa.Column('version', sa.Integer(), primary_key=True),
                    sa.Column('changed_at', sa.DateTime(timezone=True), nullable=False),
                    sa.Column('reason', sa.String(240), nullable=False),
                    sa.Column('previous', sa.JSON(), nullable=False),
                    sa.Column('updated', sa.JSON(), nullable=False))
    op.create_table('dividend_link_revocations',
                    sa.Column('id', sa.Integer(), primary_key=True),
                    sa.Column('payment_id', sa.String(), sa.ForeignKey('dividend_payments.id'), nullable=False),
                    sa.Column('revoked_at', sa.DateTime(timezone=True), nullable=False),
                    sa.Column('reason', sa.String(240), nullable=False),
                    sa.Column('association', sa.JSON(), nullable=False))
    op.create_index('dividend_link_revocations_payment', 'dividend_link_revocations', ['payment_id', 'id'])


def downgrade():
    op.drop_table('dividend_link_revocations')
    op.drop_table('dividend_payment_revisions')
    op.drop_column('dividend_payments', 'version')
