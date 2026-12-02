"""Initial ledger and persistent market cache."""
from alembic import op
import sqlalchemy as sa
revision='0001'
down_revision=None

def upgrade():
    op.create_table('instruments',sa.Column('id',sa.String(),primary_key=True),sa.Column('name',sa.String(),nullable=False),sa.Column('currency',sa.String(),nullable=False),sa.Column('exchange',sa.String(),nullable=False))
    op.create_table('transactions',sa.Column('id',sa.String(),primary_key=True),sa.Column('portfolio_id',sa.String(),nullable=False),sa.Column('instrument_id',sa.String(),sa.ForeignKey('instruments.id'),nullable=False),sa.Column('date',sa.Date(),nullable=False),sa.Column('side',sa.String(),nullable=False),sa.Column('quantity',sa.Numeric(24,8),nullable=False),sa.Column('price',sa.Numeric(24,8),nullable=False),sa.Column('fees',sa.Numeric(24,8),nullable=False),sa.Column('currency',sa.String(),nullable=False),sa.Column('is_demo',sa.Boolean(),nullable=False),sa.CheckConstraint("side IN ('BUY','SELL') AND quantity > 0 AND price > 0 AND fees >= 0"))
    op.create_index('ix_transactions_portfolio_date','transactions',['portfolio_id','date'])
    op.create_table('market_cache',sa.Column('key',sa.String(),primary_key=True),sa.Column('payload',sa.JSON(),nullable=False),sa.Column('fetched_at',sa.String(),nullable=False))
    op.create_table('watchlist',sa.Column('instrument_id',sa.String(),sa.ForeignKey('instruments.id'),primary_key=True))

def downgrade():
    for table in ['watchlist','market_cache','transactions','instruments']:
        op.drop_table(table)
