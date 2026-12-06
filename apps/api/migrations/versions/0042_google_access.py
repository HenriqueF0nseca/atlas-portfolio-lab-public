"""Associate a Google subject with an Atlas guest account."""
import sqlalchemy as sa
from alembic import context, op

revision = '0042'
down_revision = '0041'


def upgrade():
    if not context.config.attributes.get('workspace_schema'):
        op.add_column('atlas_users', sa.Column('google_subject', sa.String(255)), schema='public')
        op.create_unique_constraint('uq_atlas_users_google_subject', 'atlas_users', ['google_subject'], schema='public')
        op.alter_column('atlas_users', 'password_hash', nullable=True, schema='public')


def downgrade():
    if not context.config.attributes.get('workspace_schema'):
        op.execute("UPDATE public.atlas_users SET password_hash = repeat('0', 32) || ':' || repeat('0', 128) "
                   'WHERE password_hash IS NULL')
        op.alter_column('atlas_users', 'password_hash', nullable=False, schema='public')
        op.drop_constraint('uq_atlas_users_google_subject', 'atlas_users', schema='public', type_='unique')
        op.drop_column('atlas_users', 'google_subject', schema='public')
