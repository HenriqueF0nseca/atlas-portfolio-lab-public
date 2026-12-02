const separators = [',', ';', '\t'] as const;
export type CsvSeparator = typeof separators[number];
export type CsvDecimal = '.' | ',';
type CsvRow = {line: number; cells: string[]};
export type ParsedTradeCsv = {delimiter: CsvSeparator; headers: string[]; rows: CsvRow[]};

export const requiredTradeFields = ['instrument_id', 'date', 'side', 'quantity', 'price', 'currency'] as const;
const optionalFields = ['fees', 'fee_currency', 'executed_at', 'day_order', 'import_source', 'external_reference'] as const;
export const tradeCsvFields = [...requiredTradeFields, ...optionalFields] as const;
export type TradeCsvField = typeof tradeCsvFields[number];
export type TradeCsvMapping = Partial<Record<TradeCsvField, number>>;

function csvRows(source: string, separator: CsvSeparator): CsvRow[] {
  const rows: CsvRow[] = [];
  let cells: string[] = [];
  let value = '';
  let quoted = false;
  let closedQuote = false;
  let line = 1;
  let start = 1;
  const endCell = () => {cells.push(value.trim()); value = ''; closedQuote = false;};
  const endRow = () => {
    endCell();
    if (cells.length > 1 || cells[0]) rows.push({line: start, cells});
    cells = [];
    start = line + 1;
  };

  for (let index = 0; index < source.length; index++) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {value += '"'; index++;}
      else if (char === '"') {quoted = false; closedQuote = true;}
      else {value += char; if (char === '\n') line++;}
    } else if (char === separator) endCell();
    else if (char === '\n') {endRow(); line++;}
    else if (char === '"' && !value && !closedQuote) quoted = true;
    else if (closedQuote || char === '"') throw new Error('Linha ' + line + ' · Campo entre aspas inválido.');
    else value += char;
  }
  if (quoted) throw new Error('Linha ' + start + ' · Campo entre aspas por fechar.');
  endRow();
  return rows;
}

export function parseTradeCsv(input: string, delimiter?: CsvSeparator): ParsedTradeCsv {
  if (input.length > 2_000_000) throw new Error('O texto CSV é demasiado extenso.');
  const source = input.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  const candidates = delimiter ? [{delimiter, rows: csvRows(source, delimiter)}] : separators.flatMap(separator => {
    try {
      const rows = csvRows(source, separator);
      return rows[0]?.cells.length > 1 ? [{delimiter: separator, rows}] : [];
    } catch {return [];}
  });
  if (candidates.length !== 1) throw new Error('Não foi possível identificar o separador. Escolha-o no formulário.');
  const {rows: [header, ...rows], delimiter: detected} = candidates[0];
  if (!header || header.cells.length < 2 || rows.length === 0) throw new Error('Inclua cabeçalhos e pelo menos uma linha.');
  if (rows.length > 1000) throw new Error('O lote pode conter até 1 000 operações.');
  for (const row of rows) {
    if (row.cells.length !== header.cells.length) throw new Error('Linha ' + row.line + ' · Número de colunas diferente do cabeçalho.');
  }
  return {headers: header.cells, rows, delimiter: detected};
}

export function defaultTradeMapping(headers: string[]): TradeCsvMapping {
  return Object.fromEntries(tradeCsvFields.flatMap(field => {
    const positions = headers.flatMap((header, index) => header.toLowerCase() === field ? [index] : []);
    return positions.length === 1 ? [[field, positions[0]]] : [];
  }));
}

export async function tradeCsvSignature(csv: ParsedTradeCsv): Promise<string> {
  const input = JSON.stringify([csv.delimiter, csv.headers.map(header => header.normalize('NFC').toLowerCase())]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export function tradesFromCsv(csv: ParsedTradeCsv, mapping: TradeCsvMapping, decimal: CsvDecimal, source = '') {
  for (const field of requiredTradeFields) {
    if (mapping[field] === undefined) throw new Error('Associe uma coluna ao campo ' + field + '.');
  }
  const columns = Object.values(mapping).filter(index => index !== undefined);
  if (new Set(columns).size !== columns.length) throw new Error('Associe cada coluna a um único campo.');
  const decimalPattern = decimal === ',' ? /^\d+(,\d{1,8})?$/ : /^\d+(\.\d{1,8})?$/;
  return csv.rows.map(({line, cells}) => {
    const trade: Partial<Record<TradeCsvField, string>> = {};
    const rawSide = cells[mapping.side ?? -1]?.toUpperCase() ?? '';
    const side = ({COMPRA: 'BUY', VENDA: 'SELL'} as Record<string, string>)[rawSide] ?? rawSide;
    for (const field of tradeCsvFields) {
      const index = mapping[field];
      const value = index === undefined ? '' : cells[index] ?? '';
      if (!value) {
        if (requiredTradeFields.some(required => required === field)) throw new Error('Linha ' + line + ' · Campo obrigatório ' + field + '.');
      } else if (field === 'quantity' || field === 'price' || field === 'fees') {
        const unsigned = field === 'quantity' && side === 'SELL' ? value.replace(/^[+-]/, '') : value.replace(/^\+/, '');
        if (!decimalPattern.test(unsigned)) throw new Error('Linha ' + line + ' · Valor de ' + field + ' inválido para o separador decimal escolhido.');
        trade[field] = unsigned.replace(',', '.');
      } else if (field === 'side') {
        trade.side = side;
      } else if (field === 'currency' || field === 'fee_currency') trade[field] = value.toUpperCase();
      else trade[field] = value;
    }
    if (trade.external_reference && !trade.import_source && source.trim()) trade.import_source = source.trim();
    return trade;
  });
}
