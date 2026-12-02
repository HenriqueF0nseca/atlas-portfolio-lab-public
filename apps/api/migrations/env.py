from alembic import context
from atlas.db import Base, engine


def migrate(connection):
    context.configure(connection=connection,target_metadata=Base.metadata)
    with context.begin_transaction():
        context.run_migrations()


supplied = context.config.attributes.get('connection')
if supplied is not None:
    migrate(supplied)
else:
    with engine.connect() as connection:
        migrate(connection)
