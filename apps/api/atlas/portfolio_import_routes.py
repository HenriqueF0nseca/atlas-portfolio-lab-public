from fastapi import APIRouter
from datetime import date, datetime, timezone
from fastapi import Depends, HTTPException
from hashlib import sha256
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import literal, or_, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session as DBSession
from uuid import UUID
from .report_contracts import (
    ImportBatchEntries, ImportHistoryReport, ImportPreviewReport, ImportReceipt, ReversalPreview, ReversalReceipt,
)
from .corporate_actions import split_disposal
from .db import DividendLink, DividendPayment, ImportBatch, Instrument, Portfolio, Transaction
from .dependencies import db_session, lock_transaction_account, portfolio
from .dividend_payment_routes import NewDividendPayment, active_dividend_payments
from .engine import IncompleteData, positions
from .import_duplicates import DuplicateReview, ImportProvenance, REFERENCE_FIELDS, reference
from .ledger_queries import listing_history, split_settlements, trades
from .market_services import provider
from .provider import ProviderError, cached
from .trade_order import needs_review, trade_groups
from .trade_routes import NewTransaction, fee_conversion, validate_transaction_ledger, void_ledger_entry


router = APIRouter(tags=['Imports'])


class ImportedTrade(NewTransaction, ImportProvenance):
    pass


class ImportedDividend(NewDividendPayment, ImportProvenance):
    pass


class ImportRows(BaseModel):
    request_id: UUID
    transactions: list[ImportedTrade] = Field(max_length=1000)
    payments: list[ImportedDividend] = Field(default_factory=list, max_length=1000)

    @field_validator('transactions', 'payments', mode='before')
    @classmethod
    def check_row_count(cls, rows):
        if isinstance(rows, list) and len(rows) > 1000:
            raise ValueError('O lote aceita até 1 000 linhas por tipo de registo.')
        return rows

    @model_validator(mode='after')
    def require_operations(self):
        if not self.transactions and not self.payments:
            raise ValueError('Inclua pelo menos uma transação ou um dividendo.')
        return self


class PortfolioImport(ImportRows):
    name: str = Field(min_length=1, max_length=80)


class ExistingPortfolioImport(ImportRows):
    preview_token: str | None = Field(default=None, pattern=r'^[a-f0-9]{64}$')


def import_trade_prefix(pid, request_id):
    return str(request_id) if pid == str(request_id) else f'{pid}-{request_id}'


def matching_import_payments(db, pid, payments):
    if not payments:
        return []
    dates = {row.payment_date for row in payments}
    references = {row.external_reference for row in payments if row.external_reference is not None}
    return list(db.scalars(active_dividend_payments().where(
        DividendPayment.portfolio_id == pid,
        or_(DividendPayment.payment_date.in_(dates), DividendPayment.external_reference.in_(references)),
    )))


async def prepare_portfolio_import(body, db, *, pid, name, existing=()):
    name = name.strip()
    if not name:
        raise HTTPException(422, 'Indique o nome da conta.')
    prefix = import_trade_prefix(pid, body.request_id)
    listings, missing = {}, {}
    symbols = {row.instrument_id for row in body.transactions + body.payments}
    for symbol in sorted(symbols):
        listing = db.get(Instrument, symbol)
        if listing:
            listings[symbol] = listing
            continue
        ticker = symbol.rsplit('.', 1)[0]
        try:
            result = await cached(db, 'search:v2:' + ticker.casefold(), lambda: provider.search(ticker), 300, commit=False)
        except ProviderError:
            missing[symbol] = 'Não foi possível validar o listing no fornecedor.'
            continue
        match = next((item for item in result['data'] if item['id'] == symbol), None)
        if match is None:
            missing[symbol] = 'Listing não encontrado.'
        else:
            listings[symbol] = Instrument(**match)
    errors, warnings, duplicates = [], [], []
    transaction_lines, payments = [], []
    ready = {'transactions': 0, 'payments': 0}
    today = date.today()
    registered = {'transactions': [row for row in existing if isinstance(row, Transaction)],
                  'payments': matching_import_payments(db, pid, body.payments)}
    for category, rows, field in (('transactions', body.transactions, 'date'), ('payments', body.payments, 'payment_date')):
        duplicate_review = DuplicateReview(category, registered[category])
        seen = {}
        for number, row in enumerate(rows, start=1):
            location = {'category': category, 'line': number, 'instrument': row.instrument_id}
            duplicate = duplicate_review.compare(row, number)
            if duplicate and duplicate[0] == 'duplicate':
                duplicates.append({**location, 'message': duplicate[1]})
                continue
            if category == 'transactions':
                transaction_lines.append((number, Transaction(
                    id=f'{prefix}-t-{len(transaction_lines):04d}', portfolio_id=pid, is_demo=False,
                    **row.model_dump(exclude={'request_id'}))))
            else:
                payments.append(row)
            issues = []
            if getattr(row, field) > today:
                issues.append((field, 'A data está no futuro.'))
            listing = listings.get(row.instrument_id)
            if listing is None:
                issues.append(('instrument_id', missing[row.instrument_id]))
            elif row.currency != listing.currency:
                message = f'O listing usa {listing.currency}, mas a linha usa {row.currency}.'
                if category == 'transactions':
                    issues.append(('currency', message))
                else:
                    warnings.append({**location, 'field': 'currency', 'message': message})
            if duplicate:
                level, message = duplicate
                if level == 'error':
                    issues.append(('external_reference', message))
                else:
                    warnings.append({**location, 'message': message})
            key = tuple(row.model_dump(exclude={'request_id'}).values())
            if key in seen:
                warnings.append({**location, 'message': f'Possível duplicado da linha {seen[key]}.'})
            else:
                seen[key] = number
            errors.extend({**location, 'field': invalid_field, 'message': message} for invalid_field, message in issues)
            if not issues:
                ready[category] += 1
    for number, row in transaction_lines:
        if not row.fees or not row.fee_currency or row.fee_currency == row.currency or row.date > today:
            continue
        try:
            conversion = await fee_conversion(db, row.currency, row.fee_currency, row.fees, row.date)
            row.fee_fx_date, row.fee_fx_rate = conversion['fee_fx_date'], conversion['fee_fx_rate']
        except (ProviderError, IncompleteData, HTTPException):
            if not any(issue['category'] == 'transactions' and issue['line'] == number for issue in errors):
                ready['transactions'] -= 1
            errors.append({'category': 'transactions', 'line': number, 'instrument': row.instrument_id, 'field': 'fee_currency',
                           'message': 'Não foi possível converter a comissão na data da operação.'})
    ledger = [row for _, row in transaction_lines]
    position_impact = []
    if not errors and ledger:
        try:
            timeline = listing_history(db)
            canonical = timeline.ledger([*existing, *ledger])
            additions = {row.id for row in ledger}
            for rows in trade_groups(canonical).values():
                if needs_review(rows) and all(row.id in additions and row.day_order is None for row in rows):
                    for index, row in enumerate(rows, start=1):
                        target = getattr(row, 'trade', row)
                        target.day_order = index
            after, splits = await validate_transaction_ledger(db, [*existing, *ledger])
            before = positions(timeline.ledger(existing), today, splits=splits)
            for symbol in sorted({timeline.root(row.instrument_id) for row in ledger}):
                old = before.get(symbol, {}).get('quantity', 0)
                new = after.get(symbol, {}).get('quantity', 0)
                position_impact.append({'instrument': timeline.active(symbol, today), 'before': old, 'after': new})
        except HTTPException as error:
            errors.append({'category': 'transactions', 'line': None, 'instrument': None, 'message': str(error.detail)})
            ready['transactions'] = 0
    preview = {'name': name, 'ready': ready, 'errors': errors, 'warnings': warnings, 'duplicates': duplicates,
               'position_impact': position_impact}
    return preview, ledger, listings, payments


@router.post('/api/v1/portfolio-imports/preview', response_model=ImportPreviewReport, response_model_exclude_unset=True)
async def preview_portfolio_import(body: PortfolioImport, db: DBSession = Depends(db_session)):
    preview, _, _, _ = await prepare_portfolio_import(body, db, pid=str(body.request_id), name=body.name)
    return preview


@router.post('/api/v1/portfolio-imports', status_code=201, response_model=ImportReceipt)
async def import_portfolio(body: PortfolioImport, db: DBSession = Depends(db_session)):
    pid = str(body.request_id)
    if db.get(Portfolio, pid):
        retry = import_receipt(db, pid, body)
        if retry is not None:
            return retry
        raise HTTPException(409, 'Este lote já criou uma conta. Confirme na Carteira antes de repetir.')
    preview, ledger, listings, payments = await prepare_portfolio_import(body, db, pid=pid, name=body.name)
    if preview['errors']:
        raise HTTPException(422, preview['errors'][0]['message'])
    name = preview['name']
    for listing in listings.values():
        db.merge(listing)
    created = db.execute(insert(Portfolio).values(id=pid, name=name)
                         .on_conflict_do_nothing(index_elements=['id']).returning(Portfolio.id)).scalar()
    if not created:
        retry = import_receipt(db, pid, body)
        if retry is not None:
            return retry
        raise HTTPException(409, 'Este lote já criou uma conta.')
    return commit_import(db, body, pid, name, ledger, payments)


def import_payload_json(body, *, for_preview=False):
    excluded = {'request_id'}
    if not any(reference(row) for row in body.transactions + body.payments):
        excluded |= REFERENCE_FIELDS
    fields = {section: {'__all__': excluded} for section in ('transactions', 'payments')}
    if for_preview:
        fields['preview_token'] = True
    return body.model_dump_json(exclude=fields)


def import_digest(body):
    return sha256(import_payload_json(body).encode()).hexdigest()


def import_receipt(db, pid, body):
    batch = db.get(ImportBatch, (pid, str(body.request_id)))
    if batch is None:
        return None
    if batch.request_digest != import_digest(body) or batch.initial_name is None:
        raise HTTPException(409, 'A referência pertence a outro lote ou a uma importação anterior. Verifique o histórico.')
    return {'id': pid, 'name': batch.initial_name, 'transactions': batch.transactions, 'payments': batch.payments}


def commit_import(db, body, pid, name, ledger, payments):
    prefix = import_trade_prefix(pid, body.request_id)
    db.add_all(ledger)
    db.add_all(DividendPayment(id=f'{prefix}-d-{index:04d}', portfolio_id=pid, origin='import',
                              **row.model_dump(exclude={'request_id'}))
               for index, row in enumerate(payments))
    db.add(ImportBatch(portfolio_id=pid, request_id=str(body.request_id), imported_at=datetime.now(timezone.utc),
                      transactions=len(ledger), payments=len(payments), request_digest=import_digest(body), initial_name=name))
    db.commit()
    return {'id': pid, 'name': name, 'transactions': len(ledger), 'payments': len(payments)}


async def review_existing_import(db, pid, body):
    if pid == 'aggregated':
        raise HTTPException(422, 'Selecione uma conta concreta para importar.')
    account = db.get(Portfolio, pid)
    if account is None:
        raise HTTPException(404, 'Carteira inexistente')
    if db.get(Transaction, f'{import_trade_prefix(pid, body.request_id)}-t-0000'):
        raise HTTPException(409, 'Este lote já foi importado. Confirme em Transações antes de repetir.')
    current = trades(db, pid)
    settlements = split_settlements(db, pid)
    existing = [*current, *(split_disposal(row) for row in settlements)]
    output, ledger, listings, payments = await prepare_portfolio_import(body, db, pid=pid, name=account.name, existing=existing)
    input_rows = import_payload_json(body, for_preview=True)
    snapshot = (pid, input_rows,
                [(row.id, row.version) for row in current], [row.id for row in settlements],
                [(row.id, row.day_order, row.fee_fx_date, row.fee_fx_rate) for row in ledger],
                output['warnings'], output['errors'], output['duplicates'], output['position_impact'])
    output['preview_token'] = sha256(repr(snapshot).encode()).hexdigest()
    return output, ledger, listings, payments


@router.post('/api/v1/portfolios/{pid}/imports/preview', response_model=ImportPreviewReport, response_model_exclude_unset=True)
async def preview_existing_import(pid: str, body: ExistingPortfolioImport, db: DBSession = Depends(db_session)):
    preview, _, _, _ = await review_existing_import(db, pid, body)
    return preview


@router.post('/api/v1/portfolios/{pid}/imports', status_code=201, response_model=ImportReceipt)
async def import_into_existing(pid: str, body: ExistingPortfolioImport, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    retry = import_receipt(db, pid, body)
    if retry is not None:
        return retry
    preview, ledger, listings, payments = await review_existing_import(db, pid, body)
    if body.preview_token != preview['preview_token']:
        raise HTTPException(409, 'O lote ou a carteira mudou. Valide novamente antes de importar.')
    if preview['errors']:
        raise HTTPException(422, preview['errors'][0]['message'])
    if not ledger and not payments:
        raise HTTPException(409, 'Todas as operações deste lote já estão registadas na conta.')
    for listing in listings.values():
        db.merge(listing)
    return commit_import(db, body, pid, preview['name'], ledger, payments)


@router.get('/api/v1/portfolios/{pid}/imports', response_model=ImportHistoryReport)
def import_history(pid: str, db: DBSession = Depends(db_session)):
    portfolio(pid, db)
    query = select(ImportBatch.portfolio_id, ImportBatch.request_id, ImportBatch.imported_at,
                   ImportBatch.transactions, ImportBatch.payments, ImportBatch.reversed_at, ImportBatch.reversal_reason)
    if pid != 'aggregated':
        query = query.where(ImportBatch.portfolio_id == pid)
    rows = db.execute(query.order_by(ImportBatch.imported_at.desc(), ImportBatch.request_id.desc()).limit(51)).mappings().all()
    return {'data': [dict(row) for row in rows[:50]], 'more': len(rows) > 50}


def import_batch(db, pid, request_id):
    portfolio(pid, db)
    batch = db.get(ImportBatch, (pid, str(request_id)))
    if batch is None:
        raise HTTPException(404, 'Lote de importação inexistente.')
    return batch


def import_batch_rows(batch):
    prefix = import_trade_prefix(batch.portfolio_id, UUID(batch.request_id))
    return [(f'{prefix}-t-{index:04d}', 'transaction') for index in range(batch.transactions)] + [
        (f'{prefix}-d-{index:04d}', 'dividend-payment') for index in range(batch.payments)]


@router.get('/api/v1/portfolios/{pid}/imports/{request_id}/entries', response_model=ImportBatchEntries)
def list_import_entries(pid: str, request_id: UUID, db: DBSession = Depends(db_session)):
    batch = import_batch(db, pid, request_id)
    expected = import_batch_rows(batch)
    trade_ids = [identifier for identifier, kind in expected if kind == 'transaction']
    payment_ids = [identifier for identifier, kind in expected if kind == 'dividend-payment']
    trade_rows = select(Transaction.id, Transaction.instrument_id, Transaction.date.label('operation_date'),
                        Transaction.currency, Transaction.version, Transaction.voided_at, Transaction.side).where(
        Transaction.portfolio_id == pid, Transaction.id.in_(trade_ids))
    payment_rows = select(DividendPayment.id, DividendPayment.instrument_id, DividendPayment.payment_date,
                          DividendPayment.currency, DividendPayment.version, DividendPayment.voided_at, literal(None)).where(
        DividendPayment.portfolio_id == pid, DividendPayment.id.in_(payment_ids))
    by_id = {row.id: row for row in db.execute(trade_rows.union_all(payment_rows))}
    entries = []
    for identifier, kind in expected:
        row = by_id.get(identifier)
        if row is None:
            entries.append({'id': identifier, 'kind': kind, 'status': 'unavailable'})
            continue
        entries.append({'id': identifier, 'kind': kind, 'status': 'voided' if row.voided_at else 'active',
                        'instrument': row.instrument_id, 'operation_date': row.operation_date, 'currency': row.currency,
                        'version': row.version, 'side': row.side})
    return {'data': entries}


async def review_import_reversal(db, batch):
    if batch.reversed_at is not None:
        return [], ['O lote já foi revertido.']
    pid = batch.portfolio_id
    rows = import_batch_rows(batch)
    trade_ids = {identifier for identifier, kind in rows if kind == 'transaction'}
    payment_ids = {identifier for identifier, kind in rows if kind == 'dividend-payment'}
    current = trades(db, pid) if trade_ids else []
    transactions = [row for row in current if row.id in trade_ids]
    payments = list(db.scalars(active_dividend_payments().where(
        DividendPayment.portfolio_id == pid, DividendPayment.id.in_(payment_ids)))) if payment_ids else []
    reasons = []
    if len(transactions) != batch.transactions:
        reasons.append('Há operações do lote que já não estão no histórico.')
    if len(payments) != batch.payments:
        reasons.append('Há pagamentos do lote que já não estão no histórico.')
    if any(row.version != 1 for row in transactions):
        reasons.append('O lote contém operações com correções registadas.')
    if any(row.version != 1 for row in payments):
        reasons.append('O lote contém pagamentos com correções registadas.')
    if payment_ids and db.scalar(select(DividendLink.payment_id).where(DividendLink.payment_id.in_(payment_ids)).limit(1)):
        reasons.append('O lote contém dividendos reconciliados.')
    if transactions and not reasons:
        timeline = listing_history(db)
        affected = {timeline.root(row.instrument_id) for row in transactions}
        candidates = [row for row in current if row.id not in trade_ids]
        candidates.extend(split_disposal(row) for row in split_settlements(db, pid))
        try:
            await validate_transaction_ledger(db, [row for row in candidates if timeline.root(row.instrument_id) in affected])
        except HTTPException as error:
            reasons.append(str(error.detail))
    return transactions + payments, reasons


@router.get('/api/v1/portfolios/{pid}/imports/{request_id}/reversal-preview', response_model=ReversalPreview)
async def preview_import_reversal(pid: str, request_id: UUID, db: DBSession = Depends(db_session)):
    batch = import_batch(db, pid, request_id)
    _, reasons = await review_import_reversal(db, batch)
    return {'transactions': batch.transactions, 'payments': batch.payments, 'allowed': not reasons, 'reasons': reasons,
            'reversed_at': batch.reversed_at}


class ImportReversal(BaseModel):
    reason: str = Field(min_length=1, max_length=240, pattern=r'\S')


@router.put('/api/v1/portfolios/{pid}/imports/{request_id}/reversal', response_model=ReversalReceipt)
async def reverse_import(pid: str, request_id: UUID, body: ImportReversal, db: DBSession = Depends(db_session)):
    lock_transaction_account(db, pid)
    batch = import_batch(db, pid, request_id)
    reason = body.reason.strip()
    if batch.reversed_at is None:
        rows, reasons = await review_import_reversal(db, batch)
        if reasons:
            raise HTTPException(422, ' '.join(reasons))
        batch.reversed_at = datetime.now(timezone.utc)
        batch.reversal_reason = reason
        for row in rows:
            void_ledger_entry(db, row, reason, batch.reversed_at)
        db.commit()
    elif batch.reversal_reason != reason:
        raise HTTPException(409, 'O lote já foi revertido com outro motivo.')
    return {'reversed_at': batch.reversed_at, 'reason': batch.reversal_reason,
            'rows': [{'id': identifier, 'kind': kind, 'status': 'voided'} for identifier, kind in import_batch_rows(batch)]}
