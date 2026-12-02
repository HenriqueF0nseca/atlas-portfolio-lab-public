"""Persist price thresholds per workspace, currency and listing."""
import sqlalchemy as sa
from alembic import op

revision = '0041'
down_revision = '0040'


def upgrade():
    op.create_table('price_alerts',
                    sa.Column('instrument_id', sa.String(), sa.ForeignKey('instruments.id'), primary_key=True),
                    sa.Column('direction', sa.String(5), primary_key=True),
                    sa.Column('currency', sa.String(3), nullable=False),
                    sa.Column('threshold', sa.Numeric(24, 8), nullable=False),
                    sa.CheckConstraint("direction IN ('above', 'below') AND threshold > 0", name='price_alert_valid'))


def downgrade():
    op.drop_table('price_alerts')
