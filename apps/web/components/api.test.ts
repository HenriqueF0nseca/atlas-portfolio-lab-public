import {afterEach, describe, it, expect, vi} from 'vitest';
import {api, chartPoints} from './api';
describe('financial chart',()=>{it('preserves dates and values without generating observations',()=>{expect(chartPoints([{date:'2026-01-02',close:'223.47'},{date:'2026-01-05',close:'224.00'}],'close')).toEqual([[Date.UTC(2026,0,2),223.47],[Date.UTC(2026,0,5),224]]);expect(chartPoints([],'close')).toEqual([]);});});

afterEach(() => vi.unstubAllGlobals());

it('distinguishes proxy outages and interrupted connections from invalid requests', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response('<p>Gateway Timeout</p>', {status: 504}))
    .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    .mockResolvedValueOnce(new Response('<p>Starting</p>'));
  vi.stubGlobal('fetch', fetch);
  await expect(api('portfolios')).rejects.toMatchObject({code: 'unavailable'});
  await expect(api('portfolios')).rejects.toMatchObject({code: 'network_error'});
  await expect(api('portfolios')).rejects.toMatchObject({code: 'invalid_response'});
});
