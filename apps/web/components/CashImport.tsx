'use client';

import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api} from './api';
import {dividendMoney} from './DividendPresentation';
import {readXtbCashFile, xtbCashCsv} from './xtbImport';
import XtbBalanceReview from './XtbBalanceReview';
import {notifyDevice} from './deviceNotifications';

const labels: Record<string, string> = {OPENING: 'Saldo de abertura', STATEMENT: 'Saldo do extrato',
  DEPOSIT: 'Depósito', WITHDRAWAL: 'Levantamento'};
type Preview = {ready: number; duplicates: number; preview_token: string;
  issues: {line: number; message: string}[]; summary: {kind: string; currency: string; count: number; amount: string}[]};

export default function CashImport({account, onSaved}: {account: string; onSaved: () => void}) {
  const [file, setFile] = useState<File>();
  const [xtb, setXtb] = useState<Awaited<ReturnType<typeof readXtbCashFile>>>();
  const [current, setCurrent] = useState<{csv: string; preview: Preview; lines?: number[]}>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<{inserted: number; duplicates: number}>();
  const path = `portfolios/${encodeURIComponent(account)}/cash-imports`;
  const disclosure = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    if (window.location.hash === '#importar-extrato' && disclosure.current) {
      disclosure.current.open = true;
    }
  }, []);

  async function loadFile(selected?: File) {
    setFile(undefined);
    setXtb(undefined);
    setCurrent(undefined);
    setError('');
    setReceipt(undefined);
    if (!selected) return;
    setBusy(true);
    try {
      if (/\.xlsx$/i.test(selected.name)) setXtb(await readXtbCashFile(selected));
      else if (!/\.csv$/i.test(selected.name) || selected.size > 500_000) {
        throw new Error('Escolhe um CSV até 500 kB ou um relatório Excel .xlsx da XTB.');
      }
      setFile(selected);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    setCurrent(undefined);
    setReceipt(undefined);
    setError('');
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      const {csv, lines} = xtb ? xtbCashCsv(xtb, String(form.get('xtb-cash-currency') ?? '')) :
        {csv: await file.text(), lines: undefined};
      const preview = await api(path + '/preview', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({csv})});
      setCurrent({csv, preview, lines});
      if (preview.issues.length) void notifyDevice('import');
    } catch (failure) {
      setError((failure as Error).message);
      void notifyDevice('import');
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    if (busy || !current || current.preview.issues.length || !current.preview.ready) return;
    setBusy(true);
    setError('');
    try {
      const result = await api(path, {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({csv: current.csv, preview_token: current.preview.preview_token})});
      setReceipt(result);
      setCurrent(undefined);
      onSaved();
    } catch (failure) {
      setError((failure as Error).message);
      void notifyDevice('import');
    } finally {
      setBusy(false);
    }
  }

  const report = current?.preview;
  return <section className="panel cash-import">
    <details id="importar-extrato" ref={disclosure}><summary>Importar extrato de caixa</summary>
      <p id="cash-import-instructions">Carrega o Excel da xStation com a folha Operações em numerário para importar depósitos e levantamentos.</p>
      <details><summary>Formato CSV</summary>
        <p>CSV UTF-8 com ponto e vírgula e até 500 linhas. Usa datas AAAA-MM-DD e valores decimais sem separador de milhares.</p>
        <p><code>referencia;data;tipo;moeda;valor</code></p>
        <p>Usa <code>OPENING</code>, <code>STATEMENT</code>, <code>DEPOSIT</code> ou <code>WITHDRAWAL</code>. Depósitos e levantamentos têm valor positivo e referência estável.</p>
      </details>
      <form onSubmit={preview} onChange={() => {setCurrent(undefined); setReceipt(undefined);}}>
        <label>Ficheiro do extrato<input type="file" accept=".csv,.xlsx" aria-describedby="cash-import-instructions" disabled={busy} onChange={event => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          void loadFile(selected);
        }}/></label>
        {file && <p role="status">Ficheiro lido · <bdi>{file.name}</bdi></p>}
        {xtb && <p>Depósitos e levantamentos lidos · {xtb.moves.length}. Outras linhas ignoradas · {xtb.ignored}.</p>}
        {xtb && !xtb.accountCurrency && xtb.moves.some(row => !row.currency) &&
          <label>Moeda da conta XTB<input key={file?.name} name="xtb-cash-currency" maxLength={3}
            pattern="[A-Za-z]{3}" placeholder="EUR" required readOnly={busy}/></label>}
        <button type="submit" disabled={!file || busy}>{busy ? 'A processar…' : 'Pré-visualizar extrato'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      <XtbBalanceReview audit={xtb?.balanceAudit}/>
      {report && <section aria-label="Pré-visualização do extrato">
        <p role="status">Registos novos · {report.ready} | Já existentes · {report.duplicates} | Com problemas · {report.issues.length}</p>
        {report.issues.length > 0 && <ul>{report.issues.slice(0, 12).map((issue, index) =>
          <li key={index}>Linha {current?.lines?.[issue.line - 2] ?? issue.line} · {issue.message}</li>)}</ul>}
        {report.summary.length > 0 && <ul>{report.summary.map(row => <li key={row.kind + row.currency}>
          {labels[row.kind]} · {row.count} · {dividendMoney(row.amount, row.currency, false)}
        </li>)}</ul>}
        <button type="button" disabled={busy || Boolean(report.issues.length) || !report.ready} onClick={save}>Importar registos</button>
      </section>}
      {receipt && <p role="status">Extrato importado. Registos novos · {receipt.inserted} | Já existentes · {receipt.duplicates}</p>}
    </details>
  </section>;
}
