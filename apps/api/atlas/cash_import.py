import csv
import re
from collections import defaultdict
from datetime import date
from decimal import Decimal
from hashlib import sha256
from hmac import compare_digest
from io import StringIO
from uuid import NAMESPACE_URL, uuid5

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, ValidationError
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .cash import NewCashCheckpoint, NewCashEntry
from .db import CashCheckpoint, CashEntry, CashEntryRevision, Portfolio
from .dependencies import db_session, lock_transaction_account, portfolio


router = APIRouter(prefix='/api/v1/portfolios', tags=['Cash'])
HEADER = ['referencia', 'data', 'tipo', 'moeda', 'valor']
MAX_ROWS = 500


class CashImportFile(BaseModel):
    csv: str = Field(min_length=1, max_length=700_000)


class CommitCashImport(CashImportFile):
    preview_token: str = Field(pattern=r'^[a-f0-9]{64}$')


def checkpoint_key(day, kind, unit):
    return kind, unit, None if kind == 'OPENING' else day


def parse_rows(content, account):
    rows, issues = [], []
    reader = csv.reader(StringIO(content.lstrip('\ufeff'), newline=''), delimiter=';', strict=True)
    try:
        if [cell.strip().lower() for cell in next(reader, [])] != HEADER:
            return [], [{'line': 1, 'message': 'Cabeçalho esperado: referencia;data;tipo;moeda;valor.'}]
        for values in reader:
            line = reader.line_num
            if not any(cell.strip() for cell in values):
                continue
            if len(rows) + len(issues) >= MAX_ROWS:
                return [], [{'line': line, 'message': 'O ficheiro pode conter até 500 registos.'}]
            try:
                reference, day, kind, unit, value = (cell.strip() for cell in values)
                if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', day) or not re.fullmatch(r'[+-]?\d+(?:[,.]\d+)?', value):
                    raise ValueError()
                kind, unit = kind.upper(), unit.upper()
                fields = {'date': date.fromisoformat(day), 'kind': kind, 'currency': unit, 'amount': value.replace(',', '.')}
                if kind in {'OPENING', 'STATEMENT'}:
                    key = checkpoint_key(day, kind, unit)
                    candidate = NewCashCheckpoint(request_id=uuid5(NAMESPACE_URL, f'atlas:cash-balance:{account}:{key}'), **fields)
                else:
                    if not re.fullmatch(r'[^\x00-\x1f\x7f]{1,120}', reference):
                        raise ValueError()
                    candidate = NewCashEntry(request_id=uuid5(NAMESPACE_URL, f'atlas:cash-entry:{account}:{reference}'),
                                             from_portfolio_id=account if kind == 'WITHDRAWAL' else None,
                                             to_portfolio_id=account if kind == 'DEPOSIT' else None, **fields)
                rows.append((line, candidate))
            except (ValueError, ValidationError):
                issues.append({'line': line, 'message': 'Verifica a referência, a data, o tipo, a moeda e o valor.'})
    except csv.Error:
        issues.append({'line': reader.line_num, 'message': 'O formato do CSV está incompleto ou é inválido.'})
    if not rows and not issues:
        issues.append({'line': 1, 'message': 'O ficheiro não tem registos.'})
    return rows, issues


def reconcile_rows(db, account, content):
    rows, issues = parse_rows(content, account)
    if not rows:
        return [], 0, issues
    entry_keys = [str(row.request_id) for _, row in rows if isinstance(row, NewCashEntry)]
    checkpoint_dates = {row.date for _, row in rows if isinstance(row, NewCashCheckpoint)}
    entries = {row.id: row for row in db.scalars(select(CashEntry).where(CashEntry.id.in_(entry_keys)))}
    revisions = dict(db.execute(select(CashEntryRevision.entry_id, CashEntryRevision.previous).where(
        CashEntryRevision.entry_id.in_([row.id for row in entries.values() if row.version > 1]), CashEntryRevision.version == 2)).all())
    checkpoints = {checkpoint_key(row.date, row.kind, row.currency): row for row in db.scalars(select(CashCheckpoint).where(
        CashCheckpoint.portfolio_id == account, or_(CashCheckpoint.date.in_(checkpoint_dates), CashCheckpoint.kind == 'OPENING')))}
    ready, seen, duplicates = [], {}, 0
    for line, row in rows:
        identifier = str(row.request_id)
        fields = row.model_dump(exclude={'request_id'})
        original = seen.get(identifier)
        if original is None and isinstance(row, NewCashEntry) and (saved := entries.get(identifier)) is not None:
            previous = revisions.get(identifier)
            original = (NewCashEntry.model_validate({**previous, 'request_id': identifier}).model_dump(exclude={'request_id'})
                        if previous else {name: getattr(saved, name) for name in fields})
        if original is None and isinstance(row, NewCashCheckpoint) and (saved := checkpoints.get(checkpoint_key(row.date, row.kind, row.currency))):
            original = {name: getattr(saved, name) for name in fields}
        if original is None:
            ready.append(row)
            seen[identifier] = fields
        elif original == fields:
            duplicates += 1
        else:
            issues.append({'line': line, 'message': 'A referência do movimento ou a data do saldo já corresponde a outro valor.'})
    return ready, duplicates, sorted(issues, key=lambda issue: issue['line'])


def token(account, content):
    return sha256(f'{account}\0{content}'.encode()).hexdigest()


def require_active_account(db, account):
    portfolio(account, db)
    if account == 'aggregated' or db.get(Portfolio, account).archived_at:
        raise HTTPException(422, 'Escolhe uma carteira ativa para importar o extrato.')


@router.post('/{account}/cash-imports/preview')
def preview_cash_import(account: str, body: CashImportFile, db: Session = Depends(db_session)):
    require_active_account(db, account)
    rows, duplicates, issues = reconcile_rows(db, account, body.csv)
    counts, totals = defaultdict(int), defaultdict(Decimal)
    for row in rows:
        key = (row.kind, row.currency)
        counts[key] += 1
        totals[key] += row.amount
    summary = [{'kind': key[0], 'currency': key[1], 'count': count, 'amount': str(totals[key])}
               for key, count in sorted(counts.items())]
    return {'ready': len(rows), 'duplicates': duplicates, 'issues': issues, 'summary': summary,
            'preview_token': token(account, body.csv)}


@router.post('/{account}/cash-imports')
def import_cash(account: str, body: CommitCashImport, db: Session = Depends(db_session)):
    lock_transaction_account(db, account)
    require_active_account(db, account)
    if not compare_digest(body.preview_token, token(account, body.csv)):
        raise HTTPException(409, 'O ficheiro ou a carteira mudou. Pré-visualiza o extrato novamente.')
    rows, duplicates, issues = reconcile_rows(db, account, body.csv)
    if issues:
        raise HTTPException(422, 'O extrato tem conflitos ou linhas inválidas. Pré-visualiza-o novamente.')
    for row in rows:
        fields = {'id': str(row.request_id), **row.model_dump(exclude={'request_id'})}
        db.add(CashEntry(**fields) if isinstance(row, NewCashEntry) else CashCheckpoint(portfolio_id=account, **fields))
    db.commit()
    return {'inserted': len(rows), 'duplicates': duplicates}
