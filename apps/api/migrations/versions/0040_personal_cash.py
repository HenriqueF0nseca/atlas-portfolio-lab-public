"""Keep monthly personal income and expenses separate from investment cash."""
import sqlalchemy as sa
from alembic import op

revision = '0040'
down_revision = '0039'


def upgrade():
    op.create_table('personal_cash_entries',
                    sa.Column('id', sa.String(36), primary_key=True),
                    sa.Column('day', sa.Date(), nullable=False),
                    sa.Column('kind', sa.String(7), nullable=False),
                    sa.Column('category', sa.String(60), nullable=False),
                    sa.Column('currency', sa.String(3), nullable=False),
                    sa.Column('amount', sa.Numeric(24, 8), nullable=False),
                    sa.Column('repeat_monthly', sa.Boolean(), nullable=False),
                    sa.Column('repeat_source', sa.String(36), sa.ForeignKey('personal_cash_entries.id')),
                    sa.Column('voided', sa.Boolean(), nullable=False),
                    sa.CheckConstraint("kind IN ('income', 'expense') AND amount > 0", name='personal_cash_entry_value'),
                    sa.UniqueConstraint('repeat_source', 'day', name='personal_cash_occurrence_day'))
    op.create_index('personal_cash_entries_day', 'personal_cash_entries', ['day'])
    op.create_table('personal_cash_budgets',
                    sa.Column('month', sa.Date(), primary_key=True),
                    sa.Column('currency', sa.String(3), primary_key=True),
                    sa.Column('category', sa.String(60), primary_key=True),
                    sa.Column('amount', sa.Numeric(24, 8), nullable=False),
                    sa.CheckConstraint('amount > 0 AND EXTRACT(DAY FROM month) = 1', name='personal_cash_budget_value'))


def downgrade():
    op.drop_table('personal_cash_budgets')
    op.drop_table('personal_cash_entries')
