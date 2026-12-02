"""Store opt-in dividend notifications in each workspace."""
import sqlalchemy as sa
from alembic import op

revision = '0038'
down_revision = '0037'


def upgrade():
    op.add_column('portfolio_preferences', sa.Column('payment_notifications', sa.Boolean(), nullable=True))
    op.create_table('payment_notifications',
                    sa.Column('payment_id', sa.String(), primary_key=True),
                    sa.Column('instrument_id', sa.String(), nullable=False),
                    sa.Column('payment_date', sa.Date(), nullable=False),
                    sa.Column('currency', sa.String(3), nullable=False),
                    sa.Column('amount', sa.Numeric(24, 8), nullable=False),
                    sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
                    sa.Column('read_at', sa.DateTime(timezone=True), nullable=True))


def downgrade():
    op.drop_table('payment_notifications')
    op.drop_column('portfolio_preferences', 'payment_notifications')
