export type AccountOption = {id: string; name: string; archived_at?: string | null};

export default function AccountSelect({value, accounts, onChange, disabled, label = 'Conta', allowAggregate = true, className}: {
  value: string; accounts?: AccountOption[]; onChange: (value: string) => void; disabled?: boolean;
  label?: string; allowAggregate?: boolean; className?: string;
}) {
  const options = accounts?.filter(row => !row.archived_at || row.id === value);
  const selected = options?.find(row => row.id === value);
  const selectedName = selected ? selected.name + (selected.archived_at ? ' · Arquivada' : '') : (value === 'aggregated' ?
    (allowAggregate ? 'Aggregated' : 'Selecionar conta') : value === 'demo' ? 'Demonstração' : 'Conta selecionada');
  return <label className={className ? `account-select ${className}` : 'account-select'}>{label}
    <span className="account-select-control">
      <span aria-hidden="true" className="account-select-name">{selectedName}</span>
      <select value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
        <option value="aggregated" disabled={!allowAggregate}>{allowAggregate ? 'Aggregated' : 'Selecionar conta'}</option>
        {value !== 'aggregated' && !selected && <option value={value}>{selectedName}</option>}
        {options?.map(row => <option key={row.id} value={row.id}>{row.name}{row.archived_at && ' · Arquivada'}</option>)}
      </select>
    </span>
  </label>;
}
