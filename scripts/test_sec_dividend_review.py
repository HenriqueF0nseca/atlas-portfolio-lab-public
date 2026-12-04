from datetime import date
import unittest

from scripts.sec_dividend_review import candidate_actions, scan_issuer, scan_issuers


class DividendReviewTests(unittest.TestCase):
    def test_phrase_detection_ignores_scripts_and_rejects_generic_risk_language(self):
        html = """<script>we suspended our dividend</script>
            <p>The board may suspend its quarterly dividend.</p>
            <p>The board declared a regular quarterly dividend.</p>"""
        self.assertEqual(candidate_actions(html), [])
        self.assertEqual(candidate_actions('<p>The board has elected to suspend its quarterly common stock dividend.</p>'),
                         ['suspension'])
        self.assertEqual(candidate_actions('<p>The company has cancelled the previously declared cash dividend.</p>'),
                         ['cancellation'])
        self.assertEqual(candidate_actions('<p>The board has resumed its quarterly dividend.</p>'), ['resumption'])

    def test_scan_checks_recent_filings_and_links_only_to_sec(self):
        submissions = {'filings': {'recent': {
            'filingDate': ['2026-11-25', '2026-11-22', '2026-11-01', '2026-01-02'],
            'form': ['8-K', '8-K', '4', '8-K'],
            'accessionNumber': ['0000000123-26-000001', '0000000123-26-000002',
                                '0000000123-26-000003', '0000000123-26-000004'],
            'primaryDocument': ['current.htm', '../../other.htm', 'insider.xml', 'old.htm'],
        }}}
        calls = []

        def fetch_document(url):
            calls.append(url)
            if url.endswith('-index.htm'):
                return '<table></table>'
            return '<p>We have revised our quarterly dividend to reflect the new frequency.</p>'

        results = scan_issuer('123', submissions, date(2026, 11, 1), date(2026, 12, 1), fetch_document)
        self.assertEqual(calls, ['https://www.sec.gov/Archives/edgar/data/123/000000012326000001/current.htm',
                                 'https://www.sec.gov/Archives/edgar/data/123/000000012326000001/0000000123-26-000001-index.htm'])
        self.assertEqual(results, [{'filing_date': '2026-11-25', 'accession': '0000000123-26-000001',
                                    'form': '8-K', 'signals': ['revision'], 'url': calls[0]}])

    def test_scans_news_exhibits_in_the_same_filing_only(self):
        prefix = 'https://www.sec.gov/Archives/edgar/data/123/000000012326000001/'
        filings = {'filings': {'recent': {'filingDate': ['2026-11-25'], 'form': ['8-K'],
                                        'accessionNumber': ['0000000123-26-000001'],
                                        'primaryDocument': ['current.htm']}}}
        index = """<table>
            <tr><td>1</td><td>Press release</td><td><a href="/Archives/edgar/data/123/000000012326000001/news.htm">news.htm</a></td><td>EX-99.1</td></tr>
            <tr><td>2</td><td>Wrong folder</td><td><a href="/Archives/edgar/data/555/other.htm">other.htm</a></td><td>EX-99.2</td></tr>
            <tr><td>3</td><td>Wrong type</td><td><a href="other.htm">other.htm</a></td><td>EX-101</td></tr>
            </table>"""
        pages = {prefix + 'current.htm': '<p>Press release attached.</p>',
                 prefix + '0000000123-26-000001-index.htm': index,
                 prefix + 'news.htm': '<p>The board has elected to suspend its quarterly dividend.</p>'}
        reports = scan_issuer('123', filings, date(2026, 11, 1), date(2026, 12, 1), pages.__getitem__)
        self.assertEqual([(row['url'], row['signals']) for row in reports], [(prefix + 'news.htm', ['suspension'])])

    def test_batch_deduplicates_issuers_and_preserves_partial_results(self):
        requests = []

        def fetch(url):
            requests.append(url)
            if url.endswith('0000000123.json'):
                raise OSError('Temporary source failure')
            return '{"filings":{"recent":{"filingDate":[],"form":[],"accessionNumber":[],"primaryDocument":[]}}}'

        reports = scan_issuers(['123', '0000000123', '456'], date(2026, 12, 1), date(2026, 12, 4), fetch)
        self.assertEqual(requests, ['https://data.sec.gov/submissions/CIK0000000123.json',
                                    'https://data.sec.gov/submissions/CIK0000000456.json'])
        self.assertEqual(reports, [
            {'cik': '0000000123', 'status': 'unavailable', 'candidates': []},
            {'cik': '0000000456', 'status': 'checked', 'candidates': []},
        ])
