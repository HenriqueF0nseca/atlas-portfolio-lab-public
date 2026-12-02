"""Auditable manual links between dividends and broker payments."""
from alembic import op
import sqlalchemy as sa

revision = '0014'
down_revision = '0013'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'dividend_links',
        sa.Column('payment_id', sa.String(), sa.ForeignKey('dividend_payments.id'), primary_key=True),
        sa.Column('event_key', sa.String(64), nullable=False),
        sa.Column('event', sa.JSON(), nullable=False),
        sa.Column('reviewer', sa.String(80), nullable=False),
        sa.Column('matched_at', sa.DateTime(timezone=True), nullable=False),
    )


def downgrade():
    op.drop_table('dividend_links')
