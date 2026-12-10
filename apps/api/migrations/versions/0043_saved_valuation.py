"""Store the last complete portfolio valuation in its own workspace."""
import sqlalchemy as sa
from alembic import op

revision = '0043'
down_revision = '0042'


def upgrade():
    op.create_table(
        'saved_portfolio_valuations',
        sa.Column('portfolio_key', sa.String(), primary_key=True),
        sa.Column('currency', sa.String(3), primary_key=True),
        sa.Column('as_of', sa.Date(), nullable=False),
        sa.Column('calculated_at', sa.DateTime(timezone=True), nullable=False),
        sa.Column('value', sa.Numeric(), nullable=False),
        sa.Column('source', sa.String(), nullable=False),
    )


def downgrade():
    op.drop_table('saved_portfolio_valuations')
