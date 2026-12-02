from collections import defaultdict
from unicodedata import normalize

from pydantic import BaseModel, Field, field_validator, model_validator

REFERENCE_FIELDS = {'import_source', 'external_reference'}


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


class DuplicateReview:
    def __init__(self, category, existing):
        self.category = category
        self.references = set()
        self.by_amount = defaultdict(set)
        self.in_batch = {}
        for row in existing:
            key = reference(row)
            if key is not None:
                self.references.add(key)
            self.by_amount[comparison_key(row, category)].add(key)

    def compare(self, row, line):
        key = reference(row)
        if key is not None:
            if key in self.references:
                return 'error', 'A referência externa já foi importada nesta conta.'
            if key in self.in_batch:
                return 'error', f'Referência externa repetida na linha {self.in_batch[key]}.'
            self.in_batch[key] = line
        comparable = self.by_amount.get(comparison_key(row, self.category), ())
        if any(key is None or previous is None or key[0] != previous[0] for previous in comparable):
            return 'warning', 'Os valores coincidem com um registo desta conta. Confirme se são operações distintas.'
        return None
