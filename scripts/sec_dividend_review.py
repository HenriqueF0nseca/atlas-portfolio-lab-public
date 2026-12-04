"""Find public EDGAR filings for human review of dividend changes."""

import argparse
from datetime import date, datetime, timedelta, timezone
from html.parser import HTMLParser
import json
import os
import re
import sys
from time import sleep
from urllib.parse import urljoin
from urllib.request import HTTPRedirectHandler, Request, build_opener


ARCHIVE = 'https://www.sec.gov/Archives/edgar/data'
SUBMISSIONS = 'https://data.sec.gov/submissions'
FORMS = {'8-K', '8-K/A', '6-K', '6-K/A'}
HTML_DOCUMENT = re.compile(r'[A-Za-z0-9_.-]+\.html?')
DIVIDEND = r'(?:(?:the|its|our|previously|declared|regular|monthly|quarterly|annual|future|common|stock|cash)\s+){0,8}dividends?\b'
SIGNALS = {
    'suspension': rf'\b(?:suspended|(?:elected|decided|approved a decision) to suspend)\s+{DIVIDEND}',
    'cancellation': rf'\b(?:cancelled|canceled|(?:elected|decided) to cancel)\s+{DIVIDEND}',
    'resumption': rf'\b(?:resumed|reinstated|(?:elected|decided) to resume)\s+{DIVIDEND}',
    'revision': rf'\b(?:revised|amended|changed the frequency of)\s+{DIVIDEND}',
}


class FilingText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = set()

    def handle_starttag(self, tag, attrs):
        if tag in {'script', 'style', 'head', 'ix:hidden'}:
            self.hidden.add(tag)
        if tag in {'p', 'div', 'br', 'tr', 'li'}:
            self.parts.append(' ')

    def handle_endtag(self, tag):
        self.hidden.discard(tag)

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


class FilingExhibits(HTMLParser):
    def __init__(self):
        super().__init__()
        self.links = []
        self.column = 0
        self.link = None
        self.kind = []

    def handle_starttag(self, tag, attrs):
        if tag == 'tr':
            self.column, self.link, self.kind = 0, None, []
        elif tag == 'td':
            self.column += 1
        elif tag == 'a' and self.column == 3 and not self.link:
            self.link = dict(attrs).get('href')

    def handle_data(self, data):
        if self.column == 4:
            self.kind.append(data)

    def handle_endtag(self, tag):
        if tag == 'tr':
            if self.link and re.fullmatch(r'EX-99(?:\.\d+)?', ''.join(self.kind).strip()):
                self.links.append(self.link)
            self.column = 0


def filing_exhibits(index, directory):
    parser = FilingExhibits()
    parser.feed(index)
    parser.close()
    urls = (urljoin(directory, link) for link in parser.links)
    return list(dict.fromkeys(url for url in urls if url.startswith(directory)
                              and HTML_DOCUMENT.fullmatch(url.removeprefix(directory))))[:4]


def candidate_actions(document):
    parser = FilingText()
    parser.feed(document)
    parser.close()
    prose = re.sub(r'\s+', ' ', ''.join(parser.parts)).lower()
    return [action for action, pattern in SIGNALS.items() if re.search(pattern, prose)]


def scan_issuer(cik, submissions, start, end, fetch_document):
    if not re.fullmatch(r'[0-9]{1,10}', cik) or int(cik) == 0:
        raise ValueError('Indica um CIK válido da SEC.')
    recent = submissions['filings']['recent']
    results = []
    for day, form, accession, document in zip(recent['filingDate'], recent['form'], recent['accessionNumber'],
                                               recent['primaryDocument'], strict=True):
        if form not in FORMS or not start <= date.fromisoformat(day) <= end:
            continue
        if not re.fullmatch(r'[0-9]{10}-[0-9]{2}-[0-9]{6}', accession):
            continue
        if not HTML_DOCUMENT.fullmatch(document):
            continue
        directory = f"{ARCHIVE}/{int(cik)}/{accession.replace('-', '')}/"
        main_url = directory + document
        main_signals = candidate_actions(fetch_document(main_url))
        exhibits = filing_exhibits(fetch_document(directory + accession + '-index.htm'), directory)
        documents = [(main_url, main_signals)]
        documents.extend((url, candidate_actions(fetch_document(url))) for url in exhibits if url != main_url)
        results.extend({'filing_date': day, 'accession': accession, 'form': form, 'signals': signals, 'url': url}
                       for url, signals in documents if signals)
    return results


def scan_issuers(ciks, start, end, fetch):
    reports = []
    for cik in dict.fromkeys(cik.zfill(10) for cik in ciks):
        try:
            submissions = json.loads(fetch(f'{SUBMISSIONS}/CIK{cik}.json'))
            candidates = scan_issuer(cik, submissions, start, end, fetch)
        except (OSError, KeyError, TypeError, ValueError):
            reports.append({'cik': cik, 'status': 'unavailable', 'candidates': []})
        else:
            reports.append({'cik': cik, 'status': 'checked', 'candidates': candidates})
    return reports


class NoRedirects(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def main(argv=None):
    cli = argparse.ArgumentParser(description='Lista documentos SEC que precisam de revisão de dividendos.')
    cli.add_argument('ciks', nargs='+', metavar='CIK', help='Identificadores públicos dos emitentes na SEC')
    cli.add_argument('--days', type=int, default=30, metavar='DIAS')
    args = cli.parse_args(argv)
    contact = os.getenv('ATLAS_SEC_USER_AGENT', '').strip()
    if not re.search(r'\S+@\S+\.\S+', contact) or '\r' in contact or '\n' in contact:
        cli.error('Define ATLAS_SEC_USER_AGENT com o nome do responsável e um email de contacto válido.')
    if len(args.ciks) > 12 or any(not re.fullmatch(r'[0-9]{1,10}', cik) or int(cik) == 0 for cik in args.ciks):
        cli.error('Indica entre 1 e 12 CIK válidos.')
    if not 1 <= args.days <= 90:
        cli.error('Indica um intervalo de 1 a 90 dias.')

    opener = build_opener(NoRedirects())
    limit = 8_000_000

    def fetch(url):
        sleep(1)
        with opener.open(Request(url, headers={'User-Agent': contact}), timeout=12) as response:
            content = response.read(limit + 1)
        if len(content) > limit:
            raise ValueError('O documento excede o limite de leitura.')
        return content.decode('utf-8-sig', errors='replace')

    end = datetime.now(timezone.utc).date()
    reports = scan_issuers(args.ciks, end - timedelta(days=args.days - 1), end, fetch)
    if len(args.ciks) == 1 and reports[0]['status'] == 'checked':
        summary = {'cik': args.ciks[0], 'requires_review': True, 'candidates': reports[0]['candidates']}
    else:
        summary = {'requires_review': True, 'issuers': reports}
    print(json.dumps(summary, indent=2))
    if any(row['status'] != 'checked' for row in reports):
        print('A consulta SEC falhou. A triagem não está completa.', file=sys.stderr)
        return 1
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
