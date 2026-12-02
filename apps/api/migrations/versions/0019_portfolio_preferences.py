"""Store account order and the initial portfolio selection."""
from alembic import op
import sqlalchemy as sa

revision = '0019'
down_revision = '0018'
branch_labels = None
depends_on = None


def upgrade():
    op.add_column('portfolios', sa.Column('sort_order', sa.Integer(), nullable=True))
    op.create_table('portfolio_preferences',
                    sa.Column('id', sa.Integer(), primary_key=True),
                    sa.Column('account_id', sa.String(), sa.ForeignKey('portfolios.id'), nullable=True),
                    sa.CheckConstraint('id = 1', name='portfolio_preferences_singleton'))


def downgrade():
    op.drop_table('portfolio_preferences')
    op.drop_column('portfolios', 'sort_order')
