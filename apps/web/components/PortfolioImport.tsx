'use client';

import Link from 'next/link';
import {useEffect, useId, useRef, useState} from 'react';
import {api, ApiError} from './api';
import type {AccountOption} from './AccountSelect';
import {defaultTradeMapping, parseTradeCsv, requiredTradeFields, tradeCsvFields, tradeCsvSignature, tradesFromCsv,
  type CsvDecimal, type CsvSeparator, type ParsedTradeCsv, type TradeCsvField, type TradeCsvMapping} from './tradeCsv';
import {isXtbWorkbook, parseXtbWorkbook, readTradeWorkbook, resolveXtbListings, xtbPayments, xtbTransactions,
  type XtbExclusion} from './xtbImport';
import {readBrokerSheets, recognizeBrokerTable, resolveBrokerTrades, type BrokerReport} from './brokerImport';
import XtbBalanceReview from './XtbBalanceReview';
import {notifyDevice} from './deviceNotifications';
import {formatQuantity} from './chartPresentation';

type ImportResult = {id: string; name: string; transactions: number; payments: number};
type ImportIssue = {category: string; line: number | null; instrument?: string; field?: string; message: string};
type ImportPreview = {ready: {transactions: number; payments: number}; errors: ImportIssue[]; warnings: ImportIssue[];
  preview_token?: string; duplicates?: ImportIssue[]; position_impact?: {instrument: string; before: string; after: string}[]};
type ImportPayload = {name?: string; transactions: unknown[]; payments: unknown[]};
type ImportCategory = 'transactions' | 'payments';
type ImportSelection = Record<ImportCategory, number[]>;
type CsvImportFormat = {column_count: number; decimal: CsvDecimal; mapping: TradeCsvMapping};
const separatorLabels: Record<CsvSeparator, string> = {',': 'Vírgula', ';': 'Ponto e vírgula', '\t': 'Tabulação'};
const xtbExclusionLabels: Record<XtbExclusion, string> = {depositsAndWithdrawals: 'Depósitos e levantamentos',
  transfers: 'Transferências', interest: 'Juros sobre saldo e respetivas retenções', unsupportedProduct: 'Produtos sem suporte',
  other: 'Outros tipos de movimento'};
const csvLabels: Record<TradeCsvField, string> = {instrument_id: 'Código do ativo', date: 'Data', side: 'Operação',
  quantity: 'Quantidade', price: 'Preço unitário', currency: 'Moeda', fees: 'Comissões',
  fee_currency: 'Moeda da comissão', executed_at: 'Hora de execução', day_order: 'Ordem no dia',
  import_source: 'Origem da referência', external_reference: 'Referência externa'};

function Issues({title, rows, id, focus, exclude}: {
  title: string; rows: ImportIssue[]; id?: string; focus?: (row: ImportIssue) => void;
  exclude?: (index: number) => void;
}) {
  if (!rows.length) return null;
  return <div id={id}><h3>{title}</h3><ul className={focus && 'transaction-errors'}>{rows.map((row, index) => {
    const category = row.category === 'payments' ? 'Pagamentos' : row.category === 'transactions' ? 'Transações' : 'Lote';
    const message = [category, row.line && 'Linha ' + row.line, row.instrument,
      row.field && (csvLabels[row.field as TradeCsvField] ?? row.field), row.message].filter(Boolean).join(' · ');
    return <li key={index}>{focus ? <button type="button" onClick={() => focus(row)}>{message}</button> : message}
      {exclude && row.line && (row.category === 'transactions' || row.category === 'payments') &&
        <button type="button" className="import-issue-exclude" onClick={() => exclude(index)}>Excluir linha {row.line}</button>}
    </li>;
  })}</ul></div>;
}

export default function PortfolioImport({accounts = [], onImported}: {
  accounts?: AccountOption[]; onImported?: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<ImportResult>();
  const [preview, setPreview] = useState<ImportPreview>();
  const [validation, setValidation] = useState<ImportIssue[]>([]);
  const [destination, setDestination] = useState('');
  const [format, setFormat] = useState<'json' | 'csv' | 'xtb'>('json');
  const [separator, setSeparator] = useState<CsvSeparator | ''>('');
  const [decimal, setDecimal] = useState<CsvDecimal>('.');
  const [csv, setCsv] = useState<ParsedTradeCsv>();
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState('');
  const [readingFile, setReadingFile] = useState(false);
  const [xtb, setXtb] = useState<ReturnType<typeof parseXtbWorkbook>>();
  const [brokerFile, setBrokerFile] = useState<BrokerReport>();
  const automatic = Boolean(xtb || brokerFile);
  const [reviewedFile, setReviewedFile] = useState<{transactions: Awaited<ReturnType<typeof resolveBrokerTrades>> | ReturnType<typeof tradesFromCsv>;
    payments: ReturnType<typeof xtbPayments>}>();
  const [dividendsOnly, setDividendsOnly] = useState(false);
  const needsXtbCurrency = xtb && !xtb.accountCurrency && (
    (!dividendsOnly && xtb.trades.some(row => row.fees.some(fee => !fee.currency))) ||
    xtb.payments.some(row => !row.currency || row.taxes.some(tax => !tax.currency)));
  const [mapping, setMapping] = useState<TradeCsvMapping>({});
  const [mappingNotice, setMappingNotice] = useState('');
  const request = useRef<{fingerprint: string; path: string; payload: ImportPayload & {request_id: string};
    originalLines?: ImportSelection; originalPayload: ImportPayload; excluded?: ImportSelection} | null>(null);
  const pending = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const id = useId();
  useEffect(() => {
    if (destination && (xtb || brokerFile)) formRef.current?.requestSubmit();
  }, [xtb, brokerFile, destination, dividendsOnly]);
  const fileLine = (category: ImportCategory, index: number) => {
    const row = category === 'payments' ? xtb?.payments[index]
      : xtb?.trades[index] ?? brokerFile?.trades[index] ?? csv?.rows[index];
    return row?.line ?? index + 1;
  };
  const physicalLine = (issue: ImportIssue) => {
    const category = issue.category;
    if (!issue.line || (category !== 'transactions' && category !== 'payments')) return issue;
    const index = request.current?.originalLines?.[category][issue.line - 1] ?? issue.line - 1;
    return {...issue, line: fileLine(category, index)};
  };
  const formatErrors = validation.map(physicalLine);
  const previewErrors = (preview?.errors ?? []).map(physicalLine);
  const issues = [...formatErrors, ...previewErrors];
  const nameInvalid = issues.some(issue => issue.category === 'name');
  const batchInvalid = issues.some(issue => issue.category !== 'name');
  const descriptions = [formatErrors.length && id + '-format', previewErrors.length && id + '-review'].filter(Boolean).join(' ');

  function focusIssue(issue: ImportIssue) {
    const field = formRef.current?.elements.namedItem(issue.category === 'name' ? 'account' : automatic ? 'trade-file' : 'batch');
    if (!(field instanceof HTMLElement)) return;
    field.focus();
    if (field instanceof HTMLTextAreaElement && format === 'csv' && issue.line) {
      const lines = field.value.split('\n');
      const start = lines.slice(0, issue.line - 1).reduce((offset, line) => offset + line.length + 1, 0);
      field.setSelectionRange(start, start + (lines[issue.line - 1]?.length ?? 0));
    }
  }

  function downloadErrors() {
    const errors = [...formatErrors, ...previewErrors];
    const url = URL.createObjectURL(new Blob([JSON.stringify({errors}, null, 2) + '\n'], {type: 'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'atlas-erros-importacao.json';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function readCsv() {
    if (!formRef.current) return;
    setError('');
    setMappingNotice('');
    setCsv(undefined);
    try {
      const parsed = parseTradeCsv(String(new FormData(formRef.current).get('batch') ?? ''), separator || undefined);
      setCsv(parsed);
      setMapping(defaultTradeMapping(parsed.headers));
    } catch (failure) {setError((failure as Error).message);}
  }

  async function loadTradeFile(file: File) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    setReadingFile(true);
    setPreview(undefined);
    setValidation([]);
    setResult(undefined);
    setError('');
    setMappingNotice('');
    setCsv(undefined);
    setCsvText('');
    setXtb(undefined);
    setBrokerFile(undefined);
    setReviewedFile(undefined);
    setDividendsOnly(false);
    setFileName('');
    request.current = null;
    try {
      if (file.size === 0) throw new Error('O ficheiro está vazio. Exporta novamente o relatório da corretora.');
      if (/\.xlsx$/i.test(file.name)) {
        setFormat('xtb');
        const sheets = await readTradeWorkbook(file);
        if (isXtbWorkbook(sheets)) {
          setXtb(parseXtbWorkbook(sheets, file.name));
        } else {
          const report = readBrokerSheets(sheets);
          setFormat('csv');
          setBrokerFile(report);
        }
      } else if (/\.(csv|tsv)$/i.test(file.name)) {
        setFormat('csv');
        setSeparator('');
        setDecimal('.');
        if (file.size > 2_000_000) throw new Error('O ficheiro CSV pode ter até 2 MB.');
        const bytes = new Uint8Array(await file.arrayBuffer());
        const encoding = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le' :
          bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : undefined;
        let source;
        try {
          source = new TextDecoder(encoding ?? 'utf-8', {fatal: true}).decode(bytes);
        } catch {
          if (encoding) throw new Error('A codificação do CSV é inválida. Exporta novamente o relatório.');
          source = new TextDecoder('windows-1252').decode(bytes);
        }
        const parsed = parseTradeCsv(source);
        const report = recognizeBrokerTable(parsed);
        if (report) setBrokerFile(report);
        else {
          setCsvText(source);
          const mapped = defaultTradeMapping(parsed.headers);
          const amounts = parsed.rows.flatMap(row => [mapped.quantity, mapped.price, mapped.fees]
            .flatMap(index => index === undefined ? [] : [row.cells[index]]));
          if (amounts.some(value => value.includes(',')) && !amounts.some(value => value.includes('.'))) setDecimal(',');
          setCsv(parsed);
          setMapping(mapped);
        }
      } else throw new Error('Escolhe um ficheiro CSV, TSV ou Excel .xlsx.');
      setFileName(file.name);
    } catch (failure) {
      if (fileInput.current) fileInput.current.value = '';
      setError(failure instanceof DOMException || failure instanceof TypeError
        ? 'Não foi possível ler o ficheiro. Guarda uma cópia no dispositivo e tenta novamente.' : (failure as Error).message);
    } finally {
      pending.current = false;
      setReadingFile(false);
      setBusy(false);
    }
  }

  async function manageMapping(save: boolean) {
    if (!csv || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError('');
    setMappingNotice('');
    try {
      const path = 'import-formats/csv/' + await tradeCsvSignature(csv);
      const current: CsvImportFormat = {column_count: csv.headers.length, decimal, mapping};
      const saved: CsvImportFormat | null = await api(path, save ? {
        method: 'PUT', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(current),
      } : undefined);
      if (saved && !save) {
        if (saved.column_count !== csv.headers.length) throw new Error('O formato guardado pertence a outro cabeçalho.');
        setMapping(saved.mapping);
        setDecimal(saved.decimal);
        setPreview(undefined);
        setValidation([]);
      }
      setMappingNotice(save ? 'Mapeamento guardado.' : saved ? 'Mapeamento carregado.' : 'Sem mapeamento guardado para este cabeçalho.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setError('');
    setResult(undefined);
    setPreview(undefined);
    setValidation([]);
    pending.current = true;
    setBusy(true);
    let payload: ImportPayload;
    try {
      const account = destination ? {} : {name: String(data.get('account')).trim()};
      if (brokerFile) {
        const transactions = await resolveBrokerTrades(brokerFile, api);
        setReviewedFile({transactions, payments: []});
        payload = {...account, transactions, payments: []};
      } else if (format === 'csv') {
        if (!csv) throw new Error('Leia os cabeçalhos do CSV antes de validar o lote.');
        const transactions = tradesFromCsv(csv, mapping, decimal, String(data.get('import-source') ?? ''));
        setReviewedFile({transactions, payments: []});
        payload = {...account, transactions, payments: []};
      } else if (format === 'xtb') {
        if (!xtb) throw new Error('Escolhe um relatório Excel da XTB.');
        const report = dividendsOnly ? {...xtb, trades: []} : xtb;
        if (needsXtbCurrency) {
          throw new Error('O Atlas não encontrou a moeda da conta. Carrega o Excel original exportado pela xStation, com a folha Posições abertas ou com o nome original.');
        }
        const symbols = [...new Set([...report.trades, ...report.payments].map(row => row.symbol))];
        const {listings, missing} = await resolveXtbListings(symbols, api);
        if (missing.length) throw new Error('O fornecedor ainda não confirmou estas listagens da XTB: ' + missing.join(', ') + '.');
        const transactions = xtbTransactions(report, listings, report.accountCurrency);
        const payments = xtbPayments(report, listings, report.accountCurrency);
        setReviewedFile({transactions, payments});
        payload = {...account, transactions, payments};
      } else {
        const input = JSON.parse(String(data.get('batch')));
        if (!input || !Array.isArray(input.transactions) ||
            (input.payments !== undefined && !Array.isArray(input.payments)) ||
            (!input.transactions.length && !input.payments?.length)) throw new Error();
        payload = {...account, transactions: input.transactions, payments: input.payments ?? []};
      }
    } catch (failure) {
      setError(format !== 'json' ? (failure as Error).message :
        'Introduza um lote JSON com a lista de transações e pelo menos uma operação ou um dividendo recebido.');
      pending.current = false;
      setBusy(false);
      return;
    }
    const fingerprint = JSON.stringify([destination, payload]);
    if (request.current?.fingerprint !== fingerprint) {
      const path = destination ? 'portfolios/' + encodeURIComponent(destination) + '/imports' : 'portfolio-imports';
      request.current = {fingerprint, path, originalPayload: payload, payload: {...payload, request_id: crypto.randomUUID()}};
    }
    try {
      const checked = await api(request.current.path + '/preview', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify(request.current.payload),
      });
      setPreview(checked);
      if (checked.errors.length) void notifyDevice('import');
    } catch (failure) {
      void notifyDevice('import');
      if (failure instanceof ApiError && failure.validation.length) {
        setValidation(failure.validation.map(issue => {
          const [, category, line, field] = issue.loc;
          return {category: String(category ?? ''), line: typeof line === 'number' ? line + 1 : null,
            field: typeof field === 'string' ? field : undefined, message: issue.msg};
        }));
      } else setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function excludeFromPreview(issue: ImportIssue) {
    const active = request.current;
    const {category, line} = issue;
    if (!active || !line || pending.current || (category !== 'transactions' && category !== 'payments')) return;
    if (active.payload.transactions.length + active.payload.payments.length <= 1) {
      setError('O lote precisa de pelo menos uma operação. Podes limpar o lote para escolher outro ficheiro.');
      return;
    }
    const originalIndex = active.originalLines?.[category][line - 1] ?? line - 1;
    const excluded = active.excluded ?? {transactions: [], payments: []};
    await reviewSelection({...excluded, [category]: [...excluded[category], originalIndex].sort((a, b) => a - b)});
  }

  async function reviewSelection(excluded: ImportSelection) {
    const active = request.current;
    if (!active || pending.current) return;
    const original = active.originalPayload;
    const originalLines = {
      transactions: original.transactions.flatMap((_, index) => excluded.transactions.includes(index) ? [] : [index]),
      payments: original.payments.flatMap((_, index) => excluded.payments.includes(index) ? [] : [index]),
    };
    const payload = {...original, request_id: crypto.randomUUID(),
      transactions: originalLines.transactions.map(index => original.transactions[index]),
      payments: originalLines.payments.map(index => original.payments[index])};
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const checked = await api(active.path + '/preview', {
        method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify(payload),
      });
      request.current = {...active, payload, fingerprint: '', excluded, originalLines};
      setPreview(checked);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function confirm() {
    if (!request.current || !preview || preview.errors.length || pending.current ||
        preview.ready.transactions + preview.ready.payments === 0) return;
    pending.current = true;
    setBusy(true);
    setError('');
    try {
      const saved: ImportResult = await api(request.current.path, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...request.current.payload, preview_token: preview.preview_token})});
      setResult(saved);
      setPreview(undefined);
      setCsv(undefined);
      setCsvText('');
      setXtb(undefined);
      setBrokerFile(undefined);
      setFileName('');
      setReviewedFile(undefined);
      setDividendsOnly(false);
      request.current = null;
      formRef.current?.reset();
      onImported?.(saved.id);
    } catch (failure) {
      setError((failure as Error).message);
      void notifyDevice('import');
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  const excluded = request.current?.excluded;
  const excludedCount = (excluded?.transactions.length ?? 0) + (excluded?.payments.length ?? 0);
  const reviewedIndex = request.current?.originalLines;
  return <section className="panel transaction-import">
    <h2>Importação em lote</h2>
    <details>
      <summary>Importar transações e dividendos</summary>
      <form ref={formRef} onSubmit={submit} onChange={event => {
        if (event.target === fileInput.current) return;
        setPreview(undefined);
        setValidation([]);
        setError('');
        setMappingNotice('');
      }}>
        <label>Carregar ficheiro de transações<input ref={fileInput} type="file" name="trade-file"
          accept=".csv,.tsv,.xlsx,text/csv,text/tab-separated-values,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" disabled={busy}
          aria-describedby={(automatic || format === 'xtb') && batchInvalid ? descriptions : undefined} onChange={event => {
            const file = event.currentTarget.files?.[0];
            if (file) void loadTradeFile(file);
          }}/></label>
        <label>Destino da importação<select value={destination} disabled={busy} onChange={event => setDestination(event.target.value)}>
          <option value="">Criar conta</option>{accounts.filter(account => !account.archived_at && account.id !== 'aggregated').map(account =>
            <option key={account.id} value={account.id}>{account.name}</option>)}
        </select></label>
        {!destination && <label>Nome da nova conta<input name="account" required maxLength={80} readOnly={busy}
          aria-invalid={nameInvalid || undefined} aria-describedby={nameInvalid ? descriptions : undefined}/></label>}
        {!automatic && <label>Formato do lote<select value={format} disabled={busy} onChange={event => {
          setFormat(event.target.value as typeof format);
          if (fileInput.current) fileInput.current.value = '';
          setCsv(undefined); setCsvText(''); setXtb(undefined); setBrokerFile(undefined); setFileName('');
          setReviewedFile(undefined); setDividendsOnly(false);
        }}><option value="json">JSON</option><option value="csv">CSV de transações</option>
          <option value="xtb">Excel da XTB</option></select></label>}
        {readingFile && <p role="status">A ler o ficheiro…</p>}
        {fileName && <p role="status">Ficheiro lido · <bdi>{fileName}</bdi></p>}
        {brokerFile ? <p role="status">Compras e vendas lidas · {brokerFile.trades.length}.
          {brokerFile.ignored > 0 && ` Outros movimentos excluídos deste lote · ${brokerFile.ignored}.`}</p> :
          format === 'json' ? <label>Transações e dividendos em JSON<textarea key="json" name="batch" rows={6} required readOnly={busy}
          aria-invalid={batchInvalid || undefined} aria-describedby={batchInvalid ? descriptions : undefined}
          placeholder={'{"transactions":[...],"payments":[...]}'}/></label> : format === 'xtb' ? <>
          <p>Usa o Excel da xStation com a folha Operações em numerário. O Atlas lê compras, vendas, dividendos e comissões associadas a uma transação.</p>
          <p>Para depósitos e levantamentos, usa <Link className="import-cash-link" href={destination
            ? '/movements?account=' + encodeURIComponent(destination) + '#importar-extrato' : '/movements'}>Importar extrato de caixa</Link>.</p>
          {xtb && <p role="status">Compras e vendas lidas · {xtb.trades.length}. Outras linhas ignoradas · {xtb.ignored}.</p>}
          {xtb && <p role="status">Dividendos lidos · {xtb.payments.length}. Transações com comissão · {xtb.trades.filter(row => row.fees.length).length}.</p>}
          {xtb && xtb.ignored > 0 && <details className="xtb-exclusions">
            <summary>Ver linhas excluídas</summary>
            <dl>{(Object.keys(xtbExclusionLabels) as XtbExclusion[]).map(reason => xtb.ignoredByReason[reason] &&
              <div key={reason}><dt>{xtbExclusionLabels[reason]}</dt><dd>{xtb.ignoredByReason[reason]}</dd></div>)}</dl>
          </details>}
          {xtb && xtb.payments.length > 0 && xtb.trades.length > 0 && <label className="import-inline-choice">
            <input type="checkbox" checked={dividendsOnly} disabled={busy} onChange={event => {
              setDividendsOnly(event.target.checked);
            }}/> Importar apenas dividendos
          </label>}
          {xtb?.accountCurrency && <p>Moeda indicada no relatório · {xtb.accountCurrency}</p>}
          {xtb && xtb.warnings.length > 0 && <div>
            <p>Linhas que precisam de revisão no relatório</p>
            <ul>{xtb.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
          </div>}
        </> : <>
          <label>Transações em CSV<textarea key="csv" name="batch" rows={6} required readOnly={busy} maxLength={2_000_000} value={csvText}
            aria-invalid={batchInvalid || undefined} aria-describedby={batchInvalid ? descriptions : undefined}
            onChange={event => {
              if (fileInput.current) fileInput.current.value = '';
              setCsvText(event.target.value); setCsv(undefined); setFileName('');
            }}/></label>
          <details><summary>Exemplos de CSV</summary>
            <p>Use Compra ou Venda na coluna da operação. Pode importar uma quantidade negativa quando a linha indica explicitamente uma venda.</p>
            <p>Vírgula entre campos e ponto decimal</p>
            <pre>{'instrument_id,date,side,quantity,price,currency\nAMD.US,2026-01-02,BUY,1.25,223.47,USD'}</pre>
            <p>Ponto e vírgula entre campos e vírgula decimal</p>
            <pre>{'instrument_id;date;side;quantity;price;currency\nAMD.US;2026-01-02;BUY;1,25;223,47;USD'}</pre>
          </details>
          <label>Separador de campos<select value={separator} disabled={busy} onChange={event => {
            setSeparator(event.target.value as CsvSeparator | ''); setCsv(undefined);
          }}><option value="">Detetar automaticamente</option>{Object.entries(separatorLabels).map(([value, label]) =>
            <option key={value} value={value}>{label}</option>)}</select></label>
          <label>Separador decimal<select value={decimal} disabled={busy} onChange={event =>
            setDecimal(event.target.value === ',' ? ',' : '.') }><option value=".">Ponto (1.25)</option>
            <option value=",">Vírgula (1,25)</option></select></label>
          <button type="button" disabled={busy} onClick={readCsv}>Ler cabeçalhos</button>
          {csv && <fieldset><legend>Associar colunas</legend>
            <p role="status">Separador de campos · {separatorLabels[csv.delimiter]}</p>
            <dl>{csv.headers.map((header, index) => <div key={index}>
              <dt>{index + 1}. {header || 'Sem título'}</dt><dd>{csv.rows[0].cells[index] || 'Vazio'}</dd>
            </div>)}</dl>
            {tradeCsvFields.map(field => <label key={field}>{csvLabels[field]}
              <select value={mapping[field] ?? ''} disabled={busy} onChange={event => {
                const selected = event.target.value;
                setMapping(previous => ({...previous, [field]: selected === '' ? undefined : Number(selected)}));
              }} required={requiredTradeFields.some(required => required === field)}>
                <option value="">Escolher coluna</option>{csv.headers.map((header, index) =>
                  <option key={index} value={index}>{index + 1}. {header || 'Sem título'}</option>)}
              </select>
            </label>)}
            {mapping.external_reference !== undefined && <label>Origem padrão das referências
              <input name="import-source" maxLength={80} readOnly={busy}/></label>}
            <button type="button" disabled={busy} onClick={() => manageMapping(false)}>Carregar mapeamento</button>
            <button type="button" disabled={busy || requiredTradeFields.some(field => mapping[field] === undefined)}
              onClick={() => manageMapping(true)}>Guardar mapeamento</button>
            {mappingNotice && <p role="status">{mappingNotice}</p>}
          </fieldset>}
        </>}
        {(!automatic || !destination || error) &&
          <button disabled={busy || (format === 'xtb' && !xtb)}>{busy ? 'A processar…' : error && destination && automatic ? 'Tentar novamente' : 'Validar lote'}</button>}
        {automatic && destination && busy && <p role="status">A preparar a pré-visualização…</p>}
        <button type="button" disabled={busy} onClick={() => {
          formRef.current?.reset();
          setPreview(undefined);
          setValidation([]);
          setError('');
          setCsv(undefined);
          setCsvText('');
          setXtb(undefined);
          setBrokerFile(undefined);
          setFileName('');
          setReviewedFile(undefined);
          setDividendsOnly(false);
          setMapping({});
          setMappingNotice('');
          request.current = null;
        }}>Limpar lote</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <XtbBalanceReview audit={xtb?.balanceAudit}/>
      <Issues title="Erros de formato" rows={formatErrors} id={id + '-format'} focus={focusIssue}/>
      {preview && <section aria-label="Pré-visualização da importação">
        <p role="status">Operações validadas · {preview.ready.transactions}. Pagamentos validados · {preview.ready.payments}.</p>
        {excluded && excludedCount > 0 && <details>
          <summary>Linhas excluídas nesta revisão · {excludedCount}.</summary>
          <ul>{(['transactions', 'payments'] as const).flatMap(category => excluded[category].map(index =>
            <li key={category + ':' + index}><button type="button" disabled={busy}
              onClick={() => void reviewSelection({...excluded, [category]: excluded[category].filter(item => item !== index)})}>
              Repor {category === 'payments' ? 'pagamento' : 'operação'} da linha {fileLine(category, index)}
            </button></li>))}</ul>
        </details>}
        {!!preview.position_impact?.length && <details open>
          <summary>Impacto nas posições</summary>
          <div className="market-table" role="region" aria-label="Quantidades antes e depois" tabIndex={0}>
            <table><thead><tr><th scope="col">Ativo</th><th scope="col">Antes</th><th scope="col">Depois</th></tr></thead>
              <tbody>{preview.position_impact.map(row => <tr key={row.instrument}>
                <th scope="row">{row.instrument}</th><td>{formatQuantity(row.before)}</td><td>{formatQuantity(row.after)}</td>
              </tr>)}</tbody></table>
          </div>
        </details>}
        {(preview.errors.length > 0 || preview.warnings.length > 0 || Boolean(preview.duplicates?.length)) &&
          <p>Já registadas · {preview.duplicates?.length ?? 0}. Avisos · {preview.warnings.length}.
            {' '}Erros a corrigir · {preview.errors.length}.</p>}
        {reviewedFile && <details><summary>Ver operações do relatório</summary>
          <ul>{reviewedFile.transactions.map((trade, index) => (!reviewedIndex || reviewedIndex.transactions.includes(index)) && <li key={trade.external_reference ?? index}>
            <time dateTime={trade.date}>{trade.date}</time> · {trade.instrument_id} · {trade.side === 'BUY' ? 'Compra' : 'Venda'}
            {' · '}{trade.quantity} × {trade.price} {trade.currency}
            {trade.fees && ' · Comissão ' + trade.fees + ' ' + trade.fee_currency}
          </li>)}{reviewedFile.payments.map((payment, index) => (!reviewedIndex || reviewedIndex.payments.includes(index)) && <li key={payment.external_reference}>
            <time dateTime={payment.payment_date}>{payment.payment_date}</time> · {payment.instrument_id} ·
            {' Dividendo recebido '}{payment.received_amount} {payment.currency}
            {payment.withheld_tax && ' · Retenção ' + payment.withheld_tax + ' ' + payment.currency}
          </li>)}</ul>
        </details>}
        <Issues title="Erros a corrigir" rows={previewErrors} id={id + '-review'} focus={focusIssue}
          exclude={busy ? undefined : index => void excludeFromPreview(preview.errors[index])}/>
        <Issues title="Avisos da importação" rows={preview.warnings.map(physicalLine)}
          exclude={busy ? undefined : index => void excludeFromPreview(preview.warnings[index])}/>
        <Issues title="Operações já registadas" rows={(preview.duplicates ?? []).map(physicalLine)}/>
        <button type="button" disabled={busy || Boolean(preview.errors.length) ||
          preview.ready.transactions + preview.ready.payments === 0} onClick={confirm}>Confirmar importação</button>
      </section>}
      {(formatErrors.length > 0 || previewErrors.length > 0) && <button type="button" onClick={downloadErrors}>Descarregar erros</button>}
      {result && <p role="status">{result.name} · Operações importadas · {result.transactions}. Dividendos importados · {result.payments}. {' '}
        <Link href={'/portfolio?account=' + encodeURIComponent(result.id)}>Abrir Carteira</Link></p>}
    </details>
  </section>;
}
