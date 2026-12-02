from collections import defaultdict
from decimal import Decimal

from .engine import account_position_reader, fee_in_trade_currency


def account_ledgers(transactions):
    accounts = defaultdict(list)
    for trade in transactions:
        accounts[getattr(trade, 'portfolio_id', 'demo')].append(trade)
    return accounts


def realized_sales(transactions, start, end, *, splits=None):
    sales = []

    def record(trade, cost):
        if start and trade.date < start:
            return
        original = getattr(trade, 'trade', trade)
        fees = fee_in_trade_currency(trade)
        proceeds = trade.quantity * trade.price - fees
        sales.append({'id': trade.id, 'portfolio_id': getattr(trade, 'portfolio_id', 'demo'),
                      'instrument_id': original.instrument_id, 'date': trade.date, 'cost_as_of': trade.date,
                      'quantity': trade.quantity, 'currency': trade.currency, 'cost_basis': cost,
                      'fees': fees, 'net_proceeds': proceeds, 'gain': proceeds - cost})

    for ledger in account_ledgers(transactions).values():
        account_position_reader(ledger, end, splits=splits, on_sale=record)(end)
    return sorted(sales, key=lambda row: (row['date'], row['id']), reverse=True)


class PurchaseLots:
    def __init__(self, account):
        self.account = account
        self.open = defaultdict(list)

    def purchase(self, trade, fees):
        self.open[trade.instrument_id].append({'id': trade.id, 'portfolio_id': self.account,
            'instrument_id': trade.instrument_id, 'purchase_date': trade.date, 'quantity': trade.quantity,
            'cost': trade.quantity * trade.price + fees, 'fees': fees, 'currency': trade.currency})

    def apply_split(self, symbol, ratio, quantity):
        lots = self.open[symbol]
        for lot in lots[:-1]:
            lot['quantity'] *= ratio
        if lots:
            lots[-1]['quantity'] = quantity - sum((lot['quantity'] for lot in lots[:-1]), Decimal(0))

    def reduce(self, symbol, previous_quantity, remaining_quantity, remaining_cost):
        if not remaining_quantity:
            self.open.pop(symbol, None)
            return
        lots = self.open[symbol]
        fraction = remaining_quantity / previous_quantity
        for lot in lots[:-1]:
            lot['quantity'] *= fraction
            lot['cost'] *= fraction
            lot['fees'] *= fraction
        lots[-1]['quantity'] = remaining_quantity - sum((lot['quantity'] for lot in lots[:-1]), Decimal(0))
        lots[-1]['cost'] = remaining_cost - sum((lot['cost'] for lot in lots[:-1]), Decimal(0))
        lots[-1]['fees'] *= fraction


def open_purchase_lots(transactions, end, *, splits=None):
    rows = []
    for account, ledger in account_ledgers(transactions).items():
        lots = PurchaseLots(account)
        account_position_reader(ledger, end, splits=splits, lots=lots)(end)
        rows.extend(lot for group in lots.open.values() for lot in group)
    return sorted(rows, key=lambda row: (row['instrument_id'], row['purchase_date'], row['id']))
