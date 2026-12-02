"""Give active imports optional source-scoped external references."""
import sqlalchemy as sa
from alembic import op

revision = '0031'
down_revision = '0030'
branch_labels = None
depends_on = None
TABLES = ('transactions', 'dividend_payments')


def upgrade():
    for table in TABLES:
        op.add_column(table, sa.Column('import_source', sa.String(80)))
        op.add_column(table, sa.Column('external_reference', sa.String(120)))
        op.create_check_constraint(f'ck_{table}_reference_pair', table,
                                   '(import_source IS NULL) = (external_reference IS NULL)')
        op.create_index(f'ux_{table}_active_reference', table,
                        ['portfolio_id', 'import_source', 'external_reference'], unique=True,
                        postgresql_where=sa.text('voided_at IS NULL AND external_reference IS NOT NULL'))


def downgrade():
    db = op.get_bind()
    db.execute(sa.text('LOCK TABLE transactions, dividend_payments IN ACCESS EXCLUSIVE MODE'))
    if db.execute(sa.text(
        'SELECT EXISTS (SELECT 1 FROM transactions WHERE external_reference IS NOT NULL) '
        'OR EXISTS (SELECT 1 FROM dividend_payments WHERE external_reference IS NOT NULL)'
    )).scalar():
        raise RuntimeError('O downgrade removeria referências de importações já registadas.')
    for table in reversed(TABLES):
        op.drop_index(f'ux_{table}_active_reference', table_name=table)
        op.drop_constraint(f'ck_{table}_reference_pair', table, type_='check')
        op.drop_column(table, 'external_reference')
        op.drop_column(table, 'import_source')
