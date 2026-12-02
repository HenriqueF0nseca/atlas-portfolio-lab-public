import {expect, test} from 'vitest';
import {allocationGroups, exposureCsv} from './allocation';

test('combines direct and ETF sector exposure without filling gaps in reported weights', () => {
  const groups = allocationGroups('sector', {'AMD.US': '400', 'ETF.US': '600'}, {}, {
    'AMD.US': {kind: 'Common Stock', sector: 'Technology', holdings: []},
    'ETF.US': {kind: 'ETF', holdings: [{ticker: 'AMD.US', sector: 'Technology', weight: '50'}]},
  });
  expect(groups.map(({label, amount}) => [label, amount])).toEqual([
    ['Technology', 700],
    ['Sem classificação', 300],
  ]);
  expect(groups[0].positions.get('ETF.US')).toBe(300);
  expect(groups[0]).toMatchObject({direct: 400, indirect: 300});
});

test('keeps venue geography and ETF constituent currencies distinct', () => {
  const values = {'ETF.US': '100'};
  const listings = {'ETF.US': {currency: 'USD', exchange: 'US'}, 'STOCK.XETRA': {currency: 'EUR', exchange: 'XETRA'}};
  const profiles = {'ETF.US': {kind: 'ETF', holdings: [{ticker: 'STOCK.XETRA', country: 'Suíça', weight: '75'}]}};
  expect(allocationGroups('currency', values, listings, profiles)[0].label).toBe('USD');
  expect(allocationGroups('constituentCurrency', values, listings, profiles).map(({label, amount}) => [label, amount]))
    .toEqual([['EUR', 75], ['Sem classificação', 25]]);
  expect(allocationGroups('listingCountry', values, listings, profiles, {}, {US: 'Estados Unidos'})[0].label)
    .toBe('Estados Unidos');
  expect(allocationGroups('country', values, listings, profiles)[0].label).toBe('Suíça');
});

test('treats an inconsistent ETF holdings report as unclassified', () => {
  const groups = allocationGroups('holdings', {'ETF.US': '150'}, {}, {
    'ETF.US': {kind: 'ETF', holdings: [
      {ticker: 'A.US', weight: '70'},
      {ticker: 'B.US', weight: '60'},
    ]},
  });
  expect(groups).toHaveLength(1);
  expect(groups[0].label).toBe('Sem classificação');
  expect(groups[0].amount).toBe(150);
});

test('keeps direct holdings, missing weights and non-equity value unclassified in ETF capitalization', () => {
  const groups = allocationGroups('capitalization', {'STOCK.US': '400', 'FUND.US': '600', 'BAD.US': '100'}, {}, {
    'STOCK.US': {kind: 'Common Stock', holdings: []},
    'FUND.US': {kind: 'ETF', holdings: [], breakdown: {capitalization: {Mega: '32', Medium: '28'}}},
    'BAD.US': {kind: 'ETF', holdings: [], breakdown: {capitalization: {Mega: '80', Small: '50'}}},
  });
  expect(groups.map(({label, amount}) => [label, amount])).toEqual([
    ['Sem classificação', 740], ['Mega', 192], ['Média', 168],
  ]);
  expect(groups[1]).toMatchObject({direct: 0, indirect: 192});
});

test('sums a direct stock and two ETF contributions after confirmed listing identity', () => {
  const groups = allocationGroups('holdings', {'EXAMPLE.US': '100', 'FIRST.US': '200', 'SECOND.US': '300'}, {}, {
    'EXAMPLE.US': {kind: 'Common Stock', holdings: []},
    'FIRST.US': {kind: 'ETF', holdings: [{ticker: 'EXAMPLE.US', weight: '10'}]},
    'SECOND.US': {kind: 'ETF', holdings: [{ticker: 'EXAMPLE.XETRA', weight: '20'}]},
  }, {'EXAMPLE.US': 'US0000000001', 'EXAMPLE.XETRA': 'US0000000001'});
  const company = groups.find(group => group.label === 'EXAMPLE.US');
  expect(company?.amount).toBe(180);
  expect([...company!.positions]).toEqual([['EXAMPLE.US', 100], ['FIRST.US', 20], ['SECOND.US', 60]]);
  expect(groups.find(group => group.label === 'Sem classificação')?.amount).toBe(420);
});

test('traces an ADR and overlapping two-fund chains without assigning missing weights', () => {
  const groups = allocationGroups('holdings', {'ADR.US': '100', 'FIRST.US': '200', 'SECOND.US': '100'}, {}, {
    'ADR.US': {kind: 'ADR', issuer_id: 'issuer-x', holdings: []},
    'MAIN.XETRA': {kind: 'Common Stock', issuer_id: 'issuer-x', holdings: []},
    'FIRST.US': {kind: 'ETF', observed_on: '2026-02-01', holdings: [{ticker: 'SECOND.US', weight: '50'}]},
    'SECOND.US': {kind: 'ETF', observed_on: '2026-02-02', holdings: [{ticker: 'MAIN.XETRA', weight: '20'}]},
  });
  const company = groups.find(group => group.label === 'ADR.US')!;
  expect(company.amount).toBe(140);
  expect(company.paths.filter(path => path.funds.length).map(path => path.funds.map(fund => fund.ticker)))
    .toEqual([['FIRST.US', 'SECOND.US'], ['SECOND.US']]);
  expect(groups.find(group => group.label === 'Sem classificação')?.amount).toBe(260);
  expect(exposureCsv(groups, 'USD', '2026-02-03')).toContain('"FIRST.US > SECOND.US","2026-02-01 > 2026-02-02"');
});

test('exposure groups identified equities and reserves unknown or non-equity constituents', () => {
  const groups = allocationGroups('holdings', {'FUND.US': '200', 'UNVERIFIED.US': '60'}, {
    'BOND.US': {currency: 'USD', kind: 'Bond'},
  }, {'FUND.US': {kind: 'ETF', holdings: [
    {ticker: 'CASH.USD', weight: '10'},
    {ticker: 'BOND.US', weight: '20', sector: 'Government', industry: 'Sovereign Bonds'},
    {ticker: 'EQUITY.US', weight: '30', sector: 'Technology', industry: 'Semiconductors'},
  ]}});
  expect(groups.map(({label, amount}) => [label, amount])).toEqual([['Sem classificação', 200], ['EQUITY.US', 60]]);
  expect(groups[1]).toMatchObject({direct: 0, indirect: 60});
});
