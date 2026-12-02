'use client';

import {useState, type FormEvent} from 'react';
import {api} from './api';
import {dividendMoney} from './DividendPresentation';

const labels: Record<string, string> = {OPENING: 'Saldo de abertura', STATEMENT: 'Saldo do extrato',
  DEPOSIT: 'Depósito', WITHDRAWAL: 'Levantamento'};
type Preview = {ready: number; duplicates: number; preview_token: string;
  issues: {line: number; message: string}[]; summary: {kind: string; currency: string; count: number; amount: string}[]};

export default function CashImport({account, onSaved}: {account: string; onSaved: () => void}) {
  const [file, setFile] = useState<File>();
  const [current, setCurrent] = useState<{csv: string; preview: Preview}>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<{inserted: number; duplicates: number}>();
  const path = `portfolios/${encodeURIComponent(account)}/cash-imports`;

  async function preview(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    setCurrent(undefined);
    setReceipt(undefined);
    setError('');
    if (file.size > 500_000) {
      setError('Escolhe um CSV até 500 kB.');
      return;
    }
    setBusy(true);
    try {
      const csv = await file.text();
      const preview = await api(path + '/preview', {method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({csv})});
      setCurrent({csv, preview});
    } catch (failure) {
      setError((failure as Error).message);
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
    } finally {
      setBusy(false);
    }
  }

  const report = current?.preview;
  return <section className="panel">
    <details><summary>Importar extrato de caixa</summary>
      <p>CSV UTF-8 com ponto e vírgula e até 500 linhas. Usa datas AAAA-MM-DD e valores decimais sem separador de milhares.</p>
      <p><code>referencia;data;tipo;moeda;valor</code></p>
      <p>Tipos aceites: <code>OPENING</code>, <code>STATEMENT</code>, <code>DEPOSIT</code> e <code>WITHDRAWAL</code>. Depósitos e levantamentos têm valor positivo e uma referência estável do extrato. Regista transferências internas e conversões no formulário de movimentos.</p>
      <form onSubmit={preview}>
        <label>Ficheiro CSV do extrato<input type="file" accept=".csv,text/csv" required disabled={busy} onChange={event => {
          setFile(event.target.files?.[0]); setCurrent(undefined); setError(''); setReceipt(undefined);
        }}/></label>
        <button type="submit" disabled={!file || busy}>{busy ? 'A processar…' : 'Pré-visualizar extrato'}</button>
      </form>
      {error && <p role="alert">{error}</p>}
      {report && <section aria-label="Pré-visualização do extrato">
        <p role="status">Registos novos · {report.ready} | Já existentes · {report.duplicates} | Com problemas · {report.issues.length}</p>
        {report.issues.length > 0 && <ul>{report.issues.slice(0, 12).map((issue, index) =>
          <li key={index}>Linha {issue.line} · {issue.message}</li>)}</ul>}
        {report.summary.length > 0 && <ul>{report.summary.map(row => <li key={row.kind + row.currency}>
          {labels[row.kind]} · {row.count} · {dividendMoney(row.amount, row.currency, false)}
        </li>)}</ul>}
        <button type="button" disabled={busy || Boolean(report.issues.length) || !report.ready} onClick={save}>Importar registos</button>
      </section>}
      {receipt && <p role="status">Extrato importado. Registos novos · {receipt.inserted} | Já existentes · {receipt.duplicates}</p>}
    </details>
  </section>;
}
