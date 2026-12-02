import asyncio
from datetime import date

import httpx
import pytest

from atlas.ecb_fx import reference_rates
from atlas.provider import ProviderDataError


def test_bce_csv_checks_pair_dates_and_duplicate_observations():
    header = 'FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE\n'
    valid = 'D,GBP,EUR,SP00,A,2026-07-13,0.8\n'

    def read(body):
        def response(request):
            assert request.url.host == 'data-api.ecb.europa.eu'
            assert request.url.path.endswith('/D.GBP.EUR.SP00.A')
            assert request.url.params['startPeriod'] == '2026-07-13'
            return httpx.Response(200, text=header + body)

        return asyncio.run(reference_rates('GBP', date(2026, 7, 13), date(2026, 7, 14),
                                           transport=httpx.MockTransport(response)))

    assert read(valid) == [{'date': '2026-07-13', 'close': '0.8'}]
    for invalid in (valid + valid, valid.replace('GBP', 'USD'), valid.replace('0.8', 'NaN'),
                    valid.replace('07-13', '07-12')):
        with pytest.raises(ProviderDataError):
            read(invalid)
