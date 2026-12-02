"""Index the transaction cursor order with and without an account filter."""
from alembic import op

revision = '0016'
down_revision = '0015'
branch_labels = None
depends_on = None


def upgrade():
    op.create_index('ix_transactions_account_date_id', 'transactions', ['portfolio_id', 'date', 'id'])
    op.create_index('ix_transactions_date_id', 'transactions', ['date', 'id'])
    op.drop_index('ix_transactions_portfolio_date', table_name='transactions')


def downgrade():
    op.create_index('ix_transactions_portfolio_date', 'transactions', ['portfolio_id', 'date'])
    op.drop_index('ix_transactions_date_id', table_name='transactions')
    op.drop_index('ix_transactions_account_date_id', table_name='transactions')
