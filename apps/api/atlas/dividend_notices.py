from dataclasses import dataclass
from datetime import date
import re
from typing import Literal


@dataclass(frozen=True)
class IssuerNotice:
    isin: str
    issuer_name: str | None
    published_on: date
    cik: str
    accession: str
    filing_file: str
    action: Literal['suspended', 'schedule_changed', 'resumed']
    effective_on: date
    cancelled_payment_date: date | None = None
    cancelled_declared_on: date | None = None


ISSUER_DIVIDEND_NOTICES = {
    'ABR.US': (
        IssuerNotice('US0389231087', None, date(2026, 10, 30), '1253986',
                     '0001253986-26-000062', 'abr-09302026xearningsrelea.htm', 'suspended', date(2026, 10, 30)),
    ),
    'MNRO.US': (
        IssuerNotice('US6102361010', 'Monro Inc', date(2026, 11, 23), '876427',
                     '0001193125-26-471010', 'd125105d8k.htm', 'suspended', date(2026, 11, 23)),
    ),
    'STRC.US': (
        IssuerNotice('US5949724083', None, date(2026, 10, 29), '1050446',
                     '0001193125-26-437776', 'mstr-20261028.htm', 'schedule_changed', date(2026, 11, 1),
                     cancelled_payment_date=date(2026, 11, 15), cancelled_declared_on=date(2026, 9, 30)),
    ),
    'TSQ.US': (
        IssuerNotice('US8922311019', None, date(2026, 11, 4), '1499832',
                     '0001628280-26-069760', 'a93026pressrelease.htm', 'suspended', date(2026, 11, 4)),
    ),
}


def projection_notice(instrument, start, end):
    if instrument is None:
        return None
    name = re.sub(r'[^a-z0-9]', '', instrument.name.lower())
    notices = (
        notice for notice in ISSUER_DIVIDEND_NOTICES.get(instrument.id, ())
        if notice.published_on <= end and notice.effective_on <= end and (
            instrument.isin == notice.isin if instrument.isin else
            bool(notice.issuer_name and name == re.sub(r'[^a-z0-9]', '', notice.issuer_name.lower()))
        )
    )
    latest = max(notices, key=lambda notice: (notice.published_on, notice.accession), default=None)
    if latest is None or latest.action == 'resumed' or (latest.action == 'schedule_changed' and latest.effective_on <= start):
        return None
    accession = latest.accession.replace('-', '')
    return {'instrument': instrument.id, 'action': latest.action, 'published_on': latest.published_on,
            'cancelled_payment_date': latest.cancelled_payment_date, 'cancelled_declared_on': latest.cancelled_declared_on,
            'source_reference': latest.accession,
            'source_url': f'https://www.sec.gov/Archives/edgar/data/{latest.cik}/{accession}/{latest.filing_file}'}
