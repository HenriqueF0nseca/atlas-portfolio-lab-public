from datetime import date
from decimal import Decimal
from types import SimpleNamespace

from atlas import engine
from atlas.position_checkpoints import PositionCheckpoints


def test_edit_replays_only_affected_suffix_including_prior_removal_and_split(monkeypatch):
    first, second, third, fourth = (date(2026, 1, day) for day in (2, 5, 8, 12))

    def trade(id_, day, side, qty):
        return SimpleNamespace(id=id_, date=day, side=side, quantity=Decimal(qty), price=Decimal('10'),
                               fees=Decimal(0), currency='USD', portfolio_id='sample', instrument_id='DEMO.US')

    prefix = trade('1', first, 'BUY', '10')
    sale = trade('2', second, 'SELL', '2')
    other_sale = trade('3', fourth, 'SELL', '1')
    ledger = [prefix, sale, other_sale]
    splits = {'DEMO.US': [(third, Decimal(2))]}
    cache = PositionCheckpoints()
    builds = []
    original = engine.account_position_reader

    def read(rows, *args, **kwargs):
        builds.append([row.id for row in rows])
        return original(rows, *args, **kwargs)

    monkeypatch.setattr(engine, 'account_position_reader', read)

    def checked(rows, adjustments):
        actual = list(cache.snapshots(rows, first, fourth, splits=adjustments))
        expected = list(engine.position_snapshots(rows, first, fourth, splits=adjustments))
        assert actual == expected
        return actual, builds[-2]

    _, replayed = checked(ledger, splits)
    assert replayed == ['1', '2', '3']
    _, replayed = checked([prefix, trade('2', second, 'SELL', '4'), other_sale], splits)
    assert replayed == ['2', '3']
    result, replayed = checked([prefix, other_sale], splits)
    assert replayed == ['3']
    assert result[-1][1]['DEMO.US']['quantity'] == Decimal(19)
    result, replayed = checked([prefix, other_sale], {'DEMO.US': [(third, Decimal(3))]})
    assert replayed == ['3']
    assert result[-1][1]['DEMO.US']['quantity'] == Decimal(29)
    assert list(cache.snapshots([prefix], second, second, splits=splits)) == [
        (second, {'DEMO.US': {'quantity': Decimal(10), 'cost': Decimal(100), 'currency': 'USD'}}),
    ]
    result, replayed = checked([prefix], {})
    assert replayed == []
    assert result[-1][1]['DEMO.US']['quantity'] == Decimal(10)
