"""Opening balances and statement checkpoints by account and currency."""
from alembic import op
import sqlalchemy as sa

revision = '0008'
down_revision = '0007'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table('cash_checkpoints',
        sa.Column('id', sa.String(), primary_key=True),
        sa.Column('portfolio_id', sa.String(), sa.ForeignKey('portfolios.id'), nullable=False),
        sa.Column('kind', sa.String(), nullable=False),
        sa.Column('date', sa.Date(), nullable=False),
        sa.Column('currency', sa.String(3), nullable=False),
        sa.Column('amount', sa.Numeric(24, 8), nullable=False),
        sa.CheckConstraint("kind IN ('OPENING', 'STATEMENT')", name='cash_checkpoint_kind'),
        sa.UniqueConstraint('portfolio_id', 'kind', 'currency', 'date'))
    op.create_index('cash_one_opening', 'cash_checkpoints', ['portfolio_id', 'currency'],
                    unique=True, postgresql_where=sa.text("kind = 'OPENING'"))


def downgrade():
    op.drop_table('cash_checkpoints')
