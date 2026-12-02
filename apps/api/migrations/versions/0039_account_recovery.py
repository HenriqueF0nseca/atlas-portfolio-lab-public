"""Store guest recovery digests and access suspension in the owner schema."""
import sqlalchemy as sa
from alembic import context, op

revision = '0039'
down_revision = '0038'


def upgrade():
    if not context.config.attributes.get('workspace_schema'):
        op.add_column('atlas_users', sa.Column('recovery_digest', sa.String(64)), schema='public')
        op.add_column('atlas_users', sa.Column('disabled_at', sa.DateTime(timezone=True)), schema='public')


def downgrade():
    if not context.config.attributes.get('workspace_schema'):
        op.drop_column('atlas_users', 'disabled_at', schema='public')
        op.drop_column('atlas_users', 'recovery_digest', schema='public')
