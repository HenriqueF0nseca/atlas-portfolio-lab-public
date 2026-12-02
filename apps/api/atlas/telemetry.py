"""Operational events restricted to route templates and provider categories."""
from collections import Counter
import asyncio
import json
import logging


logger = logging.getLogger('uvicorn.error')
provider_counts = Counter()
provider_failures = Counter()
provider_requests = Counter()
http_counts = Counter()


class ProviderRequestGate:
    def __init__(self, limit=4):
        self.limit = limit
        self.semaphore = asyncio.Semaphore(limit)

    async def get(self, client, source, category, url, **options):
        async with self.semaphore:
            provider_requests[source, category] += 1
            return await client.get(url, **options)


def market_event(source, category, outcome, elapsed_ms):
    key = source, category
    provider_counts[source, category, outcome] += 1
    if outcome in ('access', 'unavailable', 'quota', 'invalid_data'):
        provider_failures[key] += 1
        logger.warning(json.dumps({'event': 'market_provider_failure', 'provider': source, 'category': category,
                                   'outcome': outcome, 'ms': elapsed_ms}))
        if provider_failures[key] == 3:
            logger.warning(json.dumps({'event': 'persistent_provider_failure', 'provider': source,
                                       'category': category, 'consecutive': 3}))
    elif outcome in ('available', 'empty', 'no_coverage'):
        provider_failures[key] = 0


def request_event(method, route, status, elapsed_ms, error_type=None):
    http_counts[method, route, status] += 1
    entry = {'event': 'request', 'method': method, 'route': route, 'status': status, 'ms': elapsed_ms}
    if error_type:
        entry['error_type'] = error_type
    (logger.error if status >= 500 else logger.info)(json.dumps(entry))
