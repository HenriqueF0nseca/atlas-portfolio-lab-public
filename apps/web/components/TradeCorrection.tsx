import {useState} from 'react';
import {api} from './api';
import {chartDate} from './chartPresentation';

type Revision = {version: number; changed_at: string; reason: string; previous: TradeEditable; updated: TradeEditable};
export type TradeEditable = {
  id: string; date: string; quantity: string; price: string; fees: string;
  executed_at?: string | null; version?: number;
  fee_currency?: string | null; fee_fx_date?: string | null; fee_fx_rate?: string | null;
  day_order?: number | null;
};

export default function TradeCorrection({trade, account, onUpdated, onRefresh}: {
  trade: TradeEditable; account: string; onUpdated: (action: 'corrected' | 'voided') => void;
  onRefresh: () => void;
}) {
  const path = 'portfolios/' + encodeURIComponent(account) + '/transactions/' + encodeURIComponent(trade.id);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [voidError, setVoidError] = useState('');
  const [correction, setCorrection] = useState<TradeEditable>();
  const [audit, setAudit] = useState<Revision[]>();
  const [auditError, setAuditError] = useState('');
  const [loadingAudit, setLoadingAudit] = useState(false);

  async function loadAudit() {
    setLoadingAudit(true);
    setAuditError('');
    try {setAudit(await api(path + '/revisions'));}
    catch (failure) {setAuditError((failure as Error).message);}
    finally {setLoadingAudit(false);}
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    if (trade.executed_at && fields.date !== trade.date && !fields.confirm_remove_time) {
      setError('Confirma a remoção da hora de execução para alterar a data desta operação.');
      return;
    }
    delete fields.confirm_remove_time;
    setBusy(true);
    setError('');
    try {
      const updated: TradeEditable = await api(path, {method: 'PATCH', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({...fields, fee_currency: fields.fee_currency || null, day_order: fields.day_order || null, version: trade.version ?? 1,
          executed_at: fields.date === trade.date ? trade.executed_at : null})});
      setCorrection(updated);
      onUpdated('corrected');
      await loadAudit();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function voidTrade(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim();
    if (!reason) {
      setVoidError('Indica o motivo da anulação.');
      return;
    }
    setBusy(true);
    setVoidError('');
    try {
      await api(path + '/void', {method: 'PUT', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({version: trade.version ?? 1, reason})});
      onUpdated('voided');
    } catch (failure) {
      setVoidError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <><details className="transaction-correction" onToggle={event => {
    if (event.currentTarget.open && !audit && !loadingAudit && !auditError) void loadAudit();
  }}>
    <summary>Corrigir operação</summary>
    {correction ? <p role="status">Correção guardada.</p> : <form onSubmit={save}>
      <label>Data<input type="date" name="date" required defaultValue={trade.date}/></label>
      <label>Quantidade<input type="number" inputMode="decimal" name="quantity" required min="0.00000001" step="0.00000001" defaultValue={trade.quantity}/></label>
      <label>Preço unitário<input type="number" inputMode="decimal" name="price" required min="0.00000001" step="0.00000001" defaultValue={trade.price}/></label>
      <label>Comissões<input type="number" inputMode="decimal" name="fees" required min="0" step="0.00000001" defaultValue={trade.fees}/></label>
      <label>Moeda da comissão<select name="fee_currency" defaultValue={trade.fee_currency ?? ''}>
        <option value="">Moeda do ativo</option><option>USD</option><option>EUR</option>
      </select></label>
      <label>Ordem no dia (opcional)<input type="number" inputMode="numeric" name="day_order" min="1" max="1000000" defaultValue={trade.day_order ?? ''}/></label>
      <label>Motivo da correção<input name="reason" maxLength={240} required/></label>
      {trade.executed_at && <label className="transaction-clear-time"><input type="checkbox" name="confirm_remove_time"/>
        Remover a hora anterior ao mudar a data</label>}
      <button type="submit" disabled={busy}>{busy ? 'A guardar…' : 'Guardar correção'}</button>
    </form>}
    {error && <div><p role="alert">{error}</p>
      <button type="button" onClick={onRefresh}>Atualizar histórico</button></div>}
    {loadingAudit && <p role="status">A obter revisões…</p>}
    {auditError && <p role="alert">{auditError} <button type="button" onClick={loadAudit}>Tentar novamente</button></p>}
    {Boolean(audit?.length) && <section aria-label="Histórico de revisões">
      <h3>Histórico de revisões</h3>
      <ol>{audit?.map(revision => <li key={revision.version}>
        <strong>{revision.reason}</strong>
        <p>Revisão {revision.version} · <time dateTime={revision.changed_at}>{chartDate(Date.parse(revision.changed_at), true, true)}</time></p>
        <dl>{(['date', 'quantity', 'price', 'fees', 'fee_currency', 'day_order', 'executed_at'] as const).filter(key =>
          revision.previous[key] !== revision.updated[key]).map(key => <div key={key}>
          <dt>{{date: 'Data', quantity: 'Quantidade', price: 'Preço unitário', fees: 'Comissões',
            fee_currency: 'Moeda da comissão', day_order: 'Ordem no dia', executed_at: 'Hora de execução'}[key]}</dt>
          <dd>{revision.previous[key] ?? '—'} → {revision.updated[key] ?? '—'}</dd>
        </div>)}</dl>
      </li>)}</ol>
    </section>}
  </details>
  <details className="transaction-correction">
    <summary>Anular operação</summary>
    <p>A anulação recalcula a posição, retira a operação dos totais e mantém o registo de auditoria.</p>
    <form onSubmit={voidTrade}>
      <label>Motivo da anulação<input name="reason" maxLength={240} required/></label>
      <button type="submit" disabled={busy}>Confirmar anulação</button>
    </form>
    {voidError && <div><p role="alert">{voidError}</p>
      <button type="button" onClick={onRefresh}>Atualizar histórico</button></div>}
  </details></>;
}
