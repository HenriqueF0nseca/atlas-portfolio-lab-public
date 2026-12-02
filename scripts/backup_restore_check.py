"""Dump a consistent snapshot and verify its restore into an empty Atlas database."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess

from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url


GUEST_SCHEMA = re.compile(r'atlas_guest_[0-9a-f]{32}\Z')


def pg_env(url):
    result = {key: value for key, value in os.environ.items() if not key.startswith('PG')}
    result.update(PGHOST=url.host or 'localhost', PGPORT=str(url.port or 5432),
                  PGDATABASE=url.database, PGUSER=url.username, PGPASSWORD=url.password or '')
    for option, variable in (('sslmode', 'PGSSLMODE'), ('sslrootcert', 'PGSSLROOTCERT'),
                             ('channel_binding', 'PGCHANNELBINDING')):
        if option in url.query:
            result[variable] = url.query[option]
    return result


def checks(connection):
    connection.execute(text("SET LOCAL TIME ZONE 'UTC'"))
    found = {}
    quote = connection.dialect.identifier_preparer.quote_identifier
    metadata = inspect(connection)
    schemas = ['public', *sorted(schema for schema in metadata.get_schema_names() if GUEST_SCHEMA.fullmatch(schema))]
    for schema in schemas:
        tables = {}
        for table in sorted(metadata.get_table_names(schema=schema)):
            digest = hashlib.sha256()
            count = 0
            for value, in connection.execution_options(stream_results=True).execute(text(
                f'SELECT row_to_json(t)::text FROM {quote(schema)}.{quote(table)} AS t ORDER BY row_to_json(t)::text COLLATE "C"'
            )):
                digest.update(value.encode('utf-8'))
                digest.update(b'\n')
                count += 1
            tables[table] = (count, digest.digest())
        found[schema] = tables
    return found


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    source = make_url(os.environ['DATABASE_URL'])
    target = make_url(os.environ['ATLAS_RESTORE_DATABASE_URL'])
    if (source.host, source.port or 5432, source.database) == (target.host, target.port or 5432, target.database):
        raise SystemExit('Origem e destino têm de ser bases distintas.')
    if not target.database or not target.database.endswith('_restore'):
        raise SystemExit('Escolhe uma base isolada cujo nome termine em _restore.')
    backup = args.output.resolve()
    backup.parent.mkdir(parents=True, exist_ok=True)
    target_engine = create_engine(target)
    with target_engine.connect() as destination:
        occupied = destination.scalar(text(
            "SELECT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'public' AND c.relkind IN ('r','p','m','v','S','f')) "
            "OR EXISTS(SELECT 1 FROM pg_namespace WHERE nspname ~ :workspace)"),
            {'workspace': r'^atlas_guest_[0-9a-f]{32}$'})
        if occupied:
            raise SystemExit('A base de verificação tem de estar vazia.')
    descriptor = os.open(backup, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(descriptor, 'wb') as output:
            source_engine = create_engine(source, isolation_level='REPEATABLE READ')
            with source_engine.begin() as connection:
                connection.execute(text('SET TRANSACTION READ ONLY'))
                snapshot = connection.scalar(text('SELECT pg_export_snapshot()'))
                subprocess.run(['pg_dump', '--format=custom', '--no-owner', '--no-acl', '--snapshot=' + snapshot],
                               env=pg_env(source), stdout=output, check=True)
                original = checks(connection)
        subprocess.run(['pg_restore', '--dbname=' + target.database, '--no-owner', '--no-acl', '--single-transaction',
                        '--exit-on-error', str(backup)], env=pg_env(target), check=True)
        with target_engine.begin() as restored:
            copy = checks(restored)
        if original != copy:
            raise SystemExit('O conteúdo restaurado difere da cópia de origem.')
        print(json.dumps({'restored': True, 'guest_workspaces_verified': len(copy) - 1,
                          'row_counts': {table: value[0] for table, value in copy['public'].items()}}))
    finally:
        target_engine.dispose()


if __name__ == '__main__':
    main()
