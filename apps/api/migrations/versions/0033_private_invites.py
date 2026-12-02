"""Store identities and single-use invitations in the owner schema."""
import sqlalchemy as sa
from alembic import context, op

revision = '0033'
down_revision = '0032'


def upgrade():
    if context.config.attributes.get('workspace_schema'):
        return
    stamp = sa.DateTime(timezone=True)
    op.create_table(
        'atlas_users',
        sa.Column('username', sa.String(32), primary_key=True),
        sa.Column('password_hash', sa.Text(), nullable=False),
        sa.Column('workspace', sa.String(48), nullable=False, unique=True),
        schema='public',
    )
    op.create_table(
        'atlas_invites',
        sa.Column('digest', sa.String(64), primary_key=True),
        sa.Column('expires_at', stamp, nullable=False),
        sa.Column('used_at', stamp),
        schema='public',
    )
    op.create_table(
        'atlas_sessions',
        sa.Column('digest', sa.String(64), primary_key=True),
        sa.Column('username', sa.String(32), sa.ForeignKey('public.atlas_users.username', ondelete='CASCADE')),
        sa.Column('expires_at', stamp, nullable=False),
        schema='public',
    )


def downgrade():
    if not context.config.attributes.get('workspace_schema'):
        for table in ('atlas_sessions', 'atlas_invites', 'atlas_users'):
            op.drop_table(table, schema='public')
