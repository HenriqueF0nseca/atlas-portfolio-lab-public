"""Persist CSV column mappings without retaining any CSV contents."""
import sqlalchemy as sa
from alembic import op

revision = '0030'
down_revision = '0029'
branch_labels = None
depends_on = None


def upgrade():
    op.create_table(
        'csv_import_formats',
        sa.Column('signature', sa.String(64), primary_key=True),
        sa.Column('column_count', sa.Integer(), nullable=False),
        sa.Column('decimal', sa.String(1), nullable=False),
        sa.Column('mapping', sa.JSON(), nullable=False),
    )


def downgrade():
    op.drop_table('csv_import_formats')
