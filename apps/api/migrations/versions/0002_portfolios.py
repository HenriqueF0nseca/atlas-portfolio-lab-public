"""Name ledger accounts independently of their currencies."""
from alembic import op
import sqlalchemy as sa

revision = '0002'
down_revision = '0001'

def upgrade():
    op.create_table('portfolios', sa.Column('id', sa.String(), primary_key=True),
                    sa.Column('name', sa.String(), nullable=False))
    op.execute("INSERT INTO portfolios (id, name) SELECT DISTINCT portfolio_id, CASE WHEN portfolio_id = 'demo' THEN 'Demonstração' ELSE portfolio_id END FROM transactions")
    op.execute("INSERT INTO portfolios (id, name) VALUES ('demo', 'Demonstração') ON CONFLICT DO NOTHING")
    op.create_foreign_key('fk_transactions_portfolio', 'transactions', 'portfolios', ['portfolio_id'], ['id'])

def downgrade():
    op.drop_constraint('fk_transactions_portfolio', 'transactions', type_='foreignkey')
    op.drop_table('portfolios')
