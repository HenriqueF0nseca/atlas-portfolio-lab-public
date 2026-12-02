"""Add private, manually valued assets and liabilities."""
import sqlalchemy as sa
from alembic import op

revision = '0037'
down_revision = '0036'


def upgrade():
    op.create_table('manual_assets', sa.Column('id', sa.String(36), primary_key=True),
                    sa.Column('name', sa.String(100), nullable=False), sa.Column('kind', sa.String(20), nullable=False),
                    sa.Column('currency', sa.String(3), nullable=False))
    op.create_table('manual_valuations', sa.Column('asset_id', sa.String(36), sa.ForeignKey('manual_assets.id'), primary_key=True),
                    sa.Column('date', sa.Date(), primary_key=True), sa.Column('amount', sa.Numeric(24, 8), nullable=False))


def downgrade():
    op.drop_table('manual_valuations')
    op.drop_table('manual_assets')
