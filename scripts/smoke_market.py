"""Optional, consumes provider quota. Run with own EODHD_API_KEY, from apps/api."""
import asyncio
import os
from datetime import date,timedelta
from atlas.provider import EODHD
async def main():
    if not os.getenv('EODHD_API_KEY'):
        raise SystemExit('EODHD_API_KEY necessária; nenhum pedido foi efetuado.')
    provider=EODHD()
    rows=await provider.search('Microsoft')
    assert rows, 'Pesquisa sem cobertura'
    print('Search listings:',[(r['id'],r['currency']) for r in rows])
    end=date.today()-timedelta(days=1)
    bars=await provider.prices('AMD.US',(end-timedelta(days=14)).isoformat(),end.isoformat())
    assert bars,'Sem EOD AMD; verificar cobertura/plano'
    print('EODHD AMD.US, as_of:',bars[-1]['date'],'observations:',len(bars))
asyncio.run(main())
