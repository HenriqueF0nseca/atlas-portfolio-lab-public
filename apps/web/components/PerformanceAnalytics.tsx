'use client';

import {useEffect, useState} from 'react';
import {api} from './api';
import ViewState from './ViewState';

type Statistic = {value: string | null; samples: number; minimum_samples: number; from: string | null;
  through: string | null; reason?: 'flat_benchmark'};
type CalendarReturn = {return: string | null; accumulated?: string | null; observations?: number;
  status: 'complete' | 'partial' | 'unavailable'; from: string | null; through: string | null;
  reasons: ('segment' | 'missing' | 'baseline')[]};
type Report = {
  monthly: (CalendarReturn & {month: string})[];
  annual?: (CalendarReturn & {year: string})[];
  drawdown: {drawdown: string; peak: string | null; trough: string | null; recovered_at: string | null} | null;
  volatility: Statistic; beta: Statistic | null; missing_dates: string[];
  reference_source?: string | null; reference_missing?: string[];
  reference_error?: string | null; warning?: string | null; stale: boolean; source: string;
};

const date = new Intl.DateTimeFormat('pt-PT', {dateStyle: 'short', timeZone: 'UTC'});
const month = new Intl.DateTimeFormat('pt-PT', {month: 'long', year: 'numeric', timeZone: 'UTC'});
const percent = new Intl.NumberFormat('pt-PT', {style: 'percent', maximumFractionDigits: 2});
const numeric = new Intl.NumberFormat('pt-PT', {maximumFractionDigits: 2});
const reasons = {
  segment: 'Cobertura de parte do período',
  missing: 'Observações em falta',
  baseline: 'Sem avaliação no dia anterior',
};

export default function PerformanceAnalytics({account, query, references}: {account: string; query: string; references: string[]}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState('');
  const [annual, setAnnual] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const reference = references.includes(selected) ? selected : references[0];
  const parameters = new URLSearchParams(query);
  if (reference) parameters.set('reference', reference);
  const key = account + ':' + parameters + ':' + attempt;
  const [state, setState] = useState<{key: string; result?: Report; error?: string}>();
  const path = 'portfolios/' + encodeURIComponent(account) + '/performance-analytics?' + parameters;
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    api(path, {signal: controller.signal})
      .then(result => {if (!controller.signal.aborted) setState({key, result});})
      .catch(error => {if (!controller.signal.aborted) setState({key, error: error.message});});
    return () => controller.abort();
  }, [key, open, path]);
  const current = state?.key === key ? state : undefined;
  const report = current?.result;
  const view = annual ? 'ano' : 'mês';
  const rows = annual ? report?.annual?.map(row => ({...row, label: row.year})) ?? [] :
    report?.monthly.map(row => ({...row, label: month.format(Date.parse(row.month + '-01'))})) ?? [];
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Rentabilidade por período e risco histórico</summary>
    {open && <>
      {references.length > 0 && <label>Referência do beta<select value={reference}
        onChange={event => setSelected(event.target.value)}>
        {references.map(id => <option key={id}>{id}</option>)}
      </select></label>}
      {!current ? <ViewState kind="loading" title="A calcular…"/> : current.error ?
        <ViewState kind="error" title="Análise indisponível"><p>{current.error}</p>
          <button type="button" onClick={() => setAttempt(value => value + 1)}>Tentar novamente</button></ViewState> : report && <>
          <p className="muted">{report.source}{report.stale && ' · Cache desatualizada'}</p>
          {report.warning && <p>{report.warning}</p>}
          <h3>Rentabilidade estimada por {view}</h3>
          {report.annual && <div className="portfolio-controls" role="group" aria-label="Agrupamento da rentabilidade">
            <button aria-pressed={!annual} onClick={() => setAnnual(false)}>Mensal</button>
            <button aria-pressed={annual} onClick={() => setAnnual(true)}>Anual</button>
          </div>}
          <div className="market-table" role="region" aria-label={'Rentabilidade por ' + view} tabIndex={0}>
            <table><thead><tr><th scope="col">{annual ? 'Ano' : 'Mês'}</th><th scope="col">Rentabilidade</th>
              <th scope="col">Acumulado</th><th scope="col">Cobertura</th></tr></thead>
              <tbody>{rows.map(row => <tr key={row.label}>
                <th scope="row">{row.label}</th>
                <td>{row.return === null ? '—' : percent.format(Number(row.return))}</td>
                <td>{row.accumulated == null ? '—' : percent.format(Number(row.accumulated))}</td>
                <td>{row.status === 'complete' ? 'Completa' : row.status === 'partial' ? 'Parcial' : 'Indisponível'}
                  {row.from && row.through && ' · ' + date.format(Date.parse(row.from)) + ' a ' + date.format(Date.parse(row.through))}
                  {row.observations !== undefined && ' · ' + (row.observations === 1 ? '1 avaliação' : row.observations + ' avaliações')}
                  {!!row.reasons.length && ' · ' + row.reasons.map(reason => reasons[reason]).join(', ')}</td>
              </tr>)}</tbody>
            </table>
          </div>
          <p className="muted">O acumulado começa na primeira avaliação utilizável. Fica indisponível a partir de uma lacuna na série.</p>
          <h3>Queda máxima e recuperação</h3>
          <p className="muted">Maior queda de um pico até ao mínimo posterior, calculada sobre o índice de rentabilidade no intervalo selecionado.</p>
          {report.drawdown ? <p>{percent.format(Number(report.drawdown.drawdown))}
            {report.drawdown.peak && report.drawdown.trough && ' · Pico de ' + date.format(Date.parse(report.drawdown.peak)) +
              ' · Mínimo de ' + date.format(Date.parse(report.drawdown.trough)) +
              (report.drawdown.recovered_at ? ' · Recuperação de ' + date.format(Date.parse(report.drawdown.recovered_at)) :
                ' · Recuperação por observar')}</p> : <p>Cobertura insuficiente para medir a queda máxima.</p>}
          <h3>Volatilidade por sessão observada</h3>
          <StatisticReading statistic={report.volatility} formatter={percent}/>
          <h3>Beta face à referência</h3>
          {report.reference_error ? <p>{report.reference_error}</p> : report.beta ? <StatisticReading statistic={report.beta} formatter={numeric}/> :
            <p>Adicione uma referência na comparação para calcular o beta.</p>}
          {reference && report.reference_source && <p className="muted">{reference} · {report.reference_source} · Fecho diário ajustado</p>}
          {!!report.reference_missing?.length && <p>Datas da referência sem câmbio, excluídas do beta · {' '}
            {report.reference_missing.map(day => date.format(Date.parse(day))).join(', ')}</p>}
          <p className="muted">O beta usa retornos em sessões comuns e na moeda da carteira. Os intervalos entre observações
            têm até sete dias. A volatilidade usa o desvio-padrão amostral, sem anualização.</p>
          {report.missing_dates.length > 0 && <details>
            <summary>Lacunas na série ({report.missing_dates.length})</summary>
            <ul>{report.missing_dates.map(day => <li key={day}>{date.format(Date.parse(day))}</li>)}</ul>
          </details>}
        </>}
    </>}
  </details>;
}

function StatisticReading({statistic, formatter}: {statistic: Statistic; formatter: Intl.NumberFormat}) {
  return <p>{statistic.value === null ? statistic.reason === 'flat_benchmark' ? 'Sem variação na referência' : 'Estimativa indisponível' :
    formatter.format(Number(statistic.value))}
  {' · '}{statistic.samples === 1 ? '1 observação' : statistic.samples + ' observações'} · Mínimo de {statistic.minimum_samples}
  {statistic.from && statistic.through && ' · ' + date.format(Date.parse(statistic.from)) + ' a ' + date.format(Date.parse(statistic.through))}</p>;
}
