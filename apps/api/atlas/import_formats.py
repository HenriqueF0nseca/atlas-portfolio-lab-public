from typing import Annotated, Literal

from fastapi import APIRouter, Path
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.dialects.postgresql import insert

from .db import CsvImportFormat, Session

router = APIRouter(prefix='/api/v1/import-formats/csv')

Signature = Annotated[str, Path(pattern=r'^[a-f0-9]{64}$')]
TradeField = Literal['instrument_id', 'date', 'side', 'quantity', 'price', 'currency', 'fees',
                     'fee_currency', 'executed_at', 'day_order', 'import_source', 'external_reference']
REQUIRED_FIELDS = {'instrument_id', 'date', 'side', 'quantity', 'price', 'currency'}


class ImportFormat(BaseModel):
    column_count: int = Field(ge=6, le=2048, strict=True)
    decimal: Literal['.', ',']
    mapping: dict[TradeField, Annotated[int, Field(ge=0, strict=True)]]

    @model_validator(mode='after')
    def validate_columns(self):
        columns = list(self.mapping.values())
        if not REQUIRED_FIELDS.issubset(self.mapping):
            raise ValueError('Associe os seis campos obrigatórios.')
        if len(columns) != len(set(columns)) or max(columns) >= self.column_count:
            raise ValueError('Escolha colunas distintas que existam no cabeçalho.')
        return self


@router.get('/{signature}', response_model=ImportFormat | None)
def read_import_format(signature: Signature):
    with Session() as db:
        row = db.get(CsvImportFormat, signature)
        return ImportFormat.model_validate(row, from_attributes=True) if row else None


@router.put('/{signature}', response_model=ImportFormat)
def save_import_format(signature: Signature, body: ImportFormat):
    values = body.model_dump()
    with Session.begin() as db:
        db.execute(text("SET LOCAL lock_timeout = '1500ms'"))
        statement = insert(CsvImportFormat).values(signature=signature, **values)
        db.execute(statement.on_conflict_do_update(index_elements=[CsvImportFormat.signature], set_=values))
    return body
