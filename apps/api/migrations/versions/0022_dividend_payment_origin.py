"""Record provenance for future registered dividend payments."""
from alembic import op
import sqlalchemy as sa

revision = '0022'
down_revision = '0021'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('dividend_payments', sa.Column('origin', sa.String(12), server_default='atlas', nullable=False))
    op.create_check_constraint('dividend_payment_origin', 'dividend_payments', "origin IN ('atlas', 'manual', 'import')")


def downgrade():
    op.drop_constraint('dividend_payment_origin', 'dividend_payments', type_='check')
    op.drop_column('dividend_payments', 'origin')
