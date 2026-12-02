import re
from contextvars import ContextVar
from pathlib import Path
from uuid import uuid4

from alembic import command
from alembic.config import Config
from sqlalchemy import event, text

from .db import Session, engine


workspace = ContextVar('atlas_workspace', default=None)
_schema_pattern = re.compile(r'atlas_guest_[0-9a-f]{32}')


def quoted_schema(name):
    if not _schema_pattern.fullmatch(name):
        raise ValueError('Esquema de carteira inválido.')
    return f'"{name}"'


@event.listens_for(Session, 'after_begin')
def choose_schema(session, transaction, connection):
    name = workspace.get()
    if name:
        connection.exec_driver_sql(f'SET LOCAL search_path TO {quoted_schema(name)}')


def migrate_workspace(connection, name):
    connection.exec_driver_sql(f'SET LOCAL search_path TO {quoted_schema(name)}')
    root = Path(__file__).resolve().parents[1]
    config = Config(str(root / 'alembic.ini'))
    config.set_main_option('script_location', str(root / 'migrations'))
    config.attributes.update(connection=connection, workspace_schema=name)
    command.upgrade(config, 'head')


def provision_workspace(connection):
    name = f'atlas_guest_{uuid4().hex}'
    connection.exec_driver_sql(f'CREATE SCHEMA {quoted_schema(name)}')
    migrate_workspace(connection, name)
    connection.execute(text("DELETE FROM portfolios WHERE id = 'demo'"))
    connection.execute(text("INSERT INTO portfolios (id, name) VALUES (:id, 'Carteira')"), {'id': str(uuid4())})
    return name


def upgrade_workspaces():
    with engine.connect() as connection:
        names = connection.execute(text('SELECT workspace FROM public.atlas_users ORDER BY workspace')).scalars().all()
    for name in names:
        with engine.begin() as connection:
            migrate_workspace(connection, name)
