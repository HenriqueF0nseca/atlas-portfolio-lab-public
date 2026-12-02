import {describe,it,expect} from 'vitest';
import {chartPoints} from './api';
describe('financial chart',()=>{it('preserves dates and values without generating observations',()=>{expect(chartPoints([{date:'2026-01-02',close:'223.47'},{date:'2026-01-05',close:'224.00'}],'close')).toEqual([[Date.UTC(2026,0,2),223.47],[Date.UTC(2026,0,5),224]]);expect(chartPoints([],'close')).toEqual([]);});});
