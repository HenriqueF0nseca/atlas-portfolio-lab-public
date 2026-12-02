export const allocationModes = {
  positions: 'Posições', kind: 'Tipo de ativo', sector: 'Setores', industry: 'Indústrias',
  country: 'País do emissor e dos constituintes', listingCountry: 'País de listagem',
  region: 'Regiões dos ETFs', currency: 'Moedas de cotação',
  constituentCurrency: 'Moedas dos constituintes de ETF', holdings: 'Exposição por empresa',
  capitalization: 'Capitalização nos ETFs',
} as const;

export type Mode = keyof typeof allocationModes;
type Holding = {ticker: string; name?: string | null; weight: string; sector?: string; industry?: string; country?: string; region?: string};
export type Profile = {kind?: string; sector?: string; industry?: string; country?: string; holdings: Holding[];
  issuer_id?: string; holdings_total?: number; holdings_weight?: string; observed_on?: string;
  inconsistent?: boolean;
  provider_updated_at?: string | null; fetched_at?: string; holdings_scope?: 'reported' | 'top_10' | null;
  breakdown?: Partial<Record<'sector' | 'region' | 'capitalization', Record<string, string>>>};
export type Listing = {currency: string; exchange?: string; kind?: string | null};
export type ContributionPath = {ticker: string; amount: number; funds: {ticker: string; observedOn?: string}[]};
export const fundDepth = 3;
const unknown = 'Sem classificação';
const equityKinds = new Set(['adr', 'gdr', 'common stock', 'ordinary share', 'ordinary shares', 'preferred stock',
  'preferred shares', 'stock', 'equity', 'reit', 'reits']);
const nonSector = /\b(?:other|unknown|unclassified|not classified|cash|fixed income|bonds?|funds?|etfs?|derivatives?|commodit(?:y|ies))\b/i;
const capitalizationLabels: Record<string, string> = {
  Mega: 'Mega', Big: 'Grande', Medium: 'Média', Small: 'Pequena', Micro: 'Micro',
};

export function allocationGroups(mode: Mode, values: Record<string, string> = {},
  listings: Record<string, Listing> = {}, profiles: Record<string, Profile> = {}, identities: Record<string, string> = {},
  exchangeCountries: Record<string, string> = {}) {
  const groups = new Map<string, {amount: number; direct: number; indirect: number; positions: Map<string, number>; paths: ContributionPath[]}>();
  const issuerByIsin = new Map(Object.entries(identities).flatMap(([ticker, isin]) =>
    profiles[ticker]?.issuer_id ? [[isin, profiles[ticker].issuer_id] as const] : []));
  const companyKey = (ticker: string) => profiles[ticker]?.issuer_id ??
    (identities[ticker] ? issuerByIsin.get(identities[ticker]) ?? 'isin:' + identities[ticker] : 'ticker:' + ticker);
  const kindOf = (ticker: string) => (profiles[ticker]?.kind ?? listings[ticker]?.kind)?.trim().toLowerCase();
  const equityIdentities = new Set(Object.keys({...profiles, ...listings})
    .filter(ticker => equityKinds.has(kindOf(ticker) ?? '')).map(companyKey));
  const companyLabels = new Map<string, string>();
  for (const ticker of [...Object.keys(values), ...Object.values(profiles).flatMap(profile => profile.holdings.map(row => row.ticker))]) {
    const identity = companyKey(ticker);
    if (!companyLabels.has(identity)) companyLabels.set(identity, ticker);
  }
  function add(label: string, ticker: string, amount: number, indirect = false, path?: ContributionPath) {
    if (!Number.isFinite(amount) || amount <= 0) return;
    const group = groups.get(label) ?? {amount: 0, direct: 0, indirect: 0, positions: new Map<string, number>(), paths: []};
    group.amount += amount;
    group[indirect ? 'indirect' : 'direct'] += amount;
    group.positions.set(ticker, (group.positions.get(ticker) ?? 0) + amount);
    if (path) group.paths.push(path);
    groups.set(label, group);
  }
  function fund(ticker: string) {
    return kindOf(ticker) === 'etf';
  }
  function lookThrough(ticker: string, origin: string, amount: number, parents: ContributionPath['funds'], holding?: Holding) {
    if (!fund(ticker)) {
      const kind = kindOf(ticker);
      const identity = companyKey(ticker);
      const classified = equityKinds.has(kind ?? '') || (!kind && (equityIdentities.has(identity) || Boolean(
        holding?.sector && holding.industry && !nonSector.test(holding.sector) && !nonSector.test(holding.industry),
      )));
      add(classified ? companyLabels.get(identity) ?? unknown : unknown, origin, amount, parents.length > 0,
        {ticker, amount, funds: parents});
      return;
    }
    const profile = profiles[ticker];
    const path = [...parents, {ticker, observedOn: profile?.observed_on}];
    const holdings = profile?.holdings ?? [];
    const weights = holdings.map(row => Number(row.weight));
    const weight = weights.reduce((sum, value) => sum + value, 0);
    if (parents.some(item => item.ticker === ticker) || parents.length >= fundDepth || profile?.inconsistent ||
        weights.some(value => !Number.isFinite(value) || value < 0) || weight > 100.1) {
      add(unknown, origin, amount, true, {ticker, amount, funds: path});
      return;
    }
    holdings.forEach((row, index) => lookThrough(row.ticker, origin, amount * weights[index] / Math.max(weight, 100), path, row));
    const remainder = amount * Math.max(0, 1 - weight / 100);
    add(unknown, origin, remainder, true, {ticker, amount: remainder, funds: path});
  }
  for (const [ticker, value] of Object.entries(values)) {
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const profile = profiles[ticker];
    if (mode === 'positions') add(ticker, ticker, amount);
    else if (mode === 'holdings') lookThrough(ticker, ticker, amount, []);
    else if (mode === 'currency') add(listings[ticker]?.currency ?? unknown, ticker, amount);
    else if (mode === 'listingCountry') add(exchangeCountries[listings[ticker]?.exchange ?? ''] ?? unknown, ticker, amount);
    else if (mode === 'kind') add(profile?.kind ?? unknown, ticker, amount);
    else if (mode === 'capitalization') {
      const weights = Object.entries(profile?.breakdown?.capitalization ?? {})
        .filter(([label]) => Object.hasOwn(capitalizationLabels, label)).map(([label, weight]) => [label, Number(weight)] as const);
      const coverage = weights.reduce((sum, [, weight]) => sum + weight, 0);
      if (fund(ticker) && coverage > 0 && coverage <= 100.01 && weights.every(([, weight]) => weight >= 0)) {
        for (const [label, weight] of weights) add(capitalizationLabels[label], ticker, amount * weight / Math.max(coverage, 100), true);
        add(unknown, ticker, amount * Math.max(0, 1 - coverage / 100), true);
      } else add(unknown, ticker, amount, fund(ticker));
    }
    else if (profile?.kind?.toUpperCase() === 'ETF') {
      const holdings = profile.holdings;
      const reported = mode === 'sector' || mode === 'region' ? Object.entries(profile.breakdown?.[mode] ?? {}) : [];
      const reportedWeight = reported.reduce((total, [, value]) => total + Number(value), 0);
      const classifiedWeight = mode === 'sector' || mode === 'region' ? holdings.reduce((total, row) =>
        total + (row[mode] ? Number(row.weight) : 0), 0) : 0;
      if (reportedWeight > classifiedWeight && reportedWeight <= 100.01) {
        for (const [label, value] of reported) add(label, ticker, amount * Number(value) / Math.max(reportedWeight, 100), true);
        add(unknown, ticker, amount * Math.max(0, 1 - reportedWeight / 100), true);
        continue;
      }
      const weight = holdings.reduce((total, row) => total + Number(row.weight), 0);
      if (!Number.isFinite(weight) || weight > 100.1) {
        add(unknown, ticker, amount, true);
        continue;
      }
      for (const row of holdings) {
        const label = mode === 'constituentCurrency' ? listings[row.ticker]?.currency : row[mode];
        add(label ?? unknown, ticker, amount * Number(row.weight) / Math.max(weight, 100), true);
      }
      add(unknown, ticker, amount * Math.max(0, 1 - weight / 100), true);
    } else {
      const label = mode === 'region' ? (profile?.kind ? 'Outras posições' : unknown)
        : mode === 'constituentCurrency' ? (profile?.kind ? 'Posições diretas' : unknown) : profile?.[mode];
      add(label ?? unknown, ticker, amount);
    }
  }
  return Array.from(groups, ([label, group]) => ({label, ...group}))
    .sort((left, right) => right.amount - left.amount || left.label.localeCompare(right.label));
}

export function exposureCsv(groups: ReturnType<typeof allocationGroups>, currency: string, evaluatedOn: string) {
  function cell(value: string) {
    const safe = /^[\t\r\n=+@-]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  }
  const rows = [['empresa', 'listing', 'valor', 'moeda', 'data_avaliacao', 'fundos', 'datas_composicao'].join(',')];
  for (const group of groups) {
    for (const path of group.paths) {
      rows.push([cell(group.label), cell(path.ticker), String(path.amount), cell(currency), cell(evaluatedOn),
        cell(path.funds.map(item => item.ticker).join(' > ')), cell(path.funds.map(item => item.observedOn ?? '').join(' > '))].join(','));
    }
  }
  return rows.join('\r\n') + '\r\n';
}
