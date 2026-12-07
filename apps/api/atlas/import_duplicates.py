from collections import defaultdict
from unicodedata import normalize

from pydantic import BaseModel, Field, field_validator, model_validator

REFERENCE_FIELDS = {'import_source', 'external_reference'}
REPEATABLE_BROKERS = {'xtb', 'trading212', 'ibkr'}


class ImportProvenance(BaseModel):
    import_source: str | None = Field(default=None, min_length=1, max_length=80)
    external_reference: str | None = Field(default=None, min_length=1, max_length=120)

    @field_validator('import_source', 'external_reference', mode='before')
    @classmethod
    def normalize_reference(cls, value, info):
        if isinstance(value, str):
            value = normalize('NFC', value.strip())
            return value.casefold() if info.field_name == 'import_source' else value
        return value

    @model_validator(mode='after')
    def require_pair(self):
        if (self.import_source is None) != (self.external_reference is None):
            raise ValueError('Indique a origem e a referência externa em conjunto.')
        return self


def reference(row):
    return (row.import_source, row.external_reference) if row.external_reference is not None else None


def comparison_key(row, category):
    if category == 'transactions':
        return row.instrument_id, row.date, row.currency, row.side, row.quantity, row.quantity * row.price
    return row.instrument_id, row.payment_date, row.currency, row.received_amount


def exact_key(row, category):
    base = comparison_key(row, category)
    if category == 'transactions':
        return (*base, row.price, row.executed_at, row.fees, row.fee_currency if row.fees else None)
    return (*base, row.withheld_tax)


class DuplicateReview:
    def __init__(self, category, existing):
        self.category = category
        self.references = defaultdict(set)
        self.by_amount = defaultdict(set)
        self.in_batch = {}
        for row in existing:
            key = reference(row)
            if key is not None:
                self.references[key].add(exact_key(row, category))
            self.by_amount[comparison_key(row, category)].add(key)

    def compare(self, row, line):
        key = reference(row)
        if key is not None:
            if key in self.in_batch:
                return 'error', f'Referência externa repetida na linha {self.in_batch[key]}.'
            self.in_batch[key] = line
            if key in self.references:
                if key[0] in REPEATABLE_BROKERS and self.references[key] == {exact_key(row, self.category)}:
                    return 'duplicate', 'Esta operação da corretora já está registada com os mesmos dados.'
                return 'error', 'A referência externa já foi importada nesta conta.'
        comparable = self.by_amount.get(comparison_key(row, self.category), ())
        if any(key is None or previous is None or key[0] != previous[0] for previous in comparable):
            return 'warning', 'Os valores coincidem com um registo desta conta. Confirme se são operações distintas.'
        return None
