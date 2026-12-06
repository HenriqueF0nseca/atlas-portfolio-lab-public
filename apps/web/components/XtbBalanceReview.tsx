import type {XtbBalanceAudit} from './xtbImport';

export default function XtbBalanceReview({audit}: {audit?: XtbBalanceAudit}) {
  if (!audit?.compared) return null;
  return <details>
    <summary>Saldos do extrato XTB · {audit.differences.length} divergências em {audit.compared} comparações</summary>
    <p>O Atlas somou cada movimento comparável ao saldo anterior indicado no ficheiro.</p>
    {audit.differences.length > 0 && <ul>
      {audit.differences.map(row => <li key={row.line}>
        Linha {row.line} · Saldo calculado {row.expected} {row.currency} · No extrato {row.reported} {row.currency}
      </li>)}
    </ul>}
  </details>;
}
