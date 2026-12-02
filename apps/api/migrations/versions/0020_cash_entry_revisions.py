"""Audit manual cash corrections without duplicating transfer legs."""
from alembic import op
import sqlalchemy as sa

revision = '0020'
down_revision = '0019'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('cash_entries', sa.Column('version', sa.Integer(), nullable=False, server_default='1'))
    op.create_table('cash_entry_revisions',
                    sa.Column('entry_id', sa.String(), sa.ForeignKey('cash_entries.id'), primary_key=True),
                    sa.Column('version', sa.Integer(), primary_key=True),
                    sa.Column('changed_at', sa.DateTime(timezone=True), nullable=False),
                    sa.Column('reason', sa.String(240), nullable=False),
                    sa.Column('previous', sa.JSON(), nullable=False),
                    sa.Column('updated', sa.JSON(), nullable=False))


def downgrade():
    op.drop_table('cash_entry_revisions')
    op.drop_column('cash_entries', 'version')
