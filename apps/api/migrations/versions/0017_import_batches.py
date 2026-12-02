"""Record new portfolio import batches and their account."""
from alembic import op
import sqlalchemy as sa

revision = '0017'
down_revision = '0016'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'import_batches',
        sa.Column('portfolio_id', sa.String(), sa.ForeignKey('portfolios.id'), primary_key=True),
        sa.Column('request_id', sa.String(), primary_key=True),
        sa.Column('imported_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('transactions', sa.Integer(), nullable=False),
        sa.Column('payments', sa.Integer(), nullable=False),
    )
    op.create_index('ix_import_batches_account_stamp', 'import_batches', ['portfolio_id', 'imported_at', 'request_id'])


def downgrade():
    op.drop_table('import_batches')
