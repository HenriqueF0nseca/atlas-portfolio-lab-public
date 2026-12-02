from csv import DictWriter
from io import StringIO


TRADE_COLUMNS = ('id', 'portfolio_id', 'instrument_id', 'date', 'side', 'quantity', 'price', 'currency',
                 'fees', 'fee_currency', 'fee_fx_date', 'fee_fx_rate', 'executed_at', 'day_order', 'is_demo', 'version')


def trades_csv(rows, *, include_header=True):
    with StringIO(newline='') as output:
        writer = DictWriter(output, TRADE_COLUMNS, extrasaction='ignore')
        if include_header:
            writer.writeheader()
        writer.writerows(rows)
        return output.getvalue()
