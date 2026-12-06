'use client';

import {useEffect, useMemo, useRef, useState} from 'react';
import {init} from './chartEngine';
import {useAtlasTheme} from './AtlasTheme';
import {chartAmount, chartDate, chartTheme, nearestObservation, observationAtOrBefore, type ChartDateSelection} from './chartPresentation';

type Observation = {date: string; value: number};
export type BenchmarkSeries = {label: string; rows: Observation[]; method?: string; dividends?: string; source?: string};

const timestamp = (stamp: number) => stamp;

export default function BenchmarkChart({series, selection}: {series: BenchmarkSeries[]; selection?: ChartDateSelection}) {
  const ref = useRef<HTMLDivElement>(null);
  const theme = useAtlasTheme();
  const [showTable, setShowTable] = useState(false);
  const {dates, timestamps, chartSeries} = useMemo(() => {
    const observations = series.map(item => new Map(item.rows.filter(row => row.value >= 0 && Number.isFinite(row.value))
      .map(row => [row.date, row.value])));
    const common = [...(observations[0]?.keys() ?? [])].filter(day => observations.every(index => index.has(day))).sort();
    const baseline = common.findIndex(day => observations.every(index => (index.get(day) ?? 0) > 0));
    const dates = baseline < 0 ? [] : common.slice(baseline);
    const chartSeries = series.map((item, index) => ({
      label: item.label, values: dates.map(day => observations[index].get(day)! / observations[index].get(dates[0])! * 100),
    }));
    return {dates, timestamps: dates.map(day => Date.parse(day)), chartSeries};
  }, [series]);
  const start = dates[0], end = dates.at(-1);
  const hasRange = dates.length >= 2;
  const setStamp = selection?.onChange;
  const selected = selection?.stamp === undefined ? dates.length - 1 :
    observationAtOrBefore(timestamps, selection.stamp, timestamp);
  const selectedDay = timestamps[selected];
  useEffect(() => {
    if (!hasRange || !ref.current) return;
    const {axisLabel, splitLine, tooltip} = chartTheme(ref.current);
    const chart = init(ref.current, undefined, {renderer: 'svg'});
    chart.setOption({
      useUTC: true,
      animation: false,
      color: theme === 'dark'
        ? ['#c5a5ff', '#69dab7', '#ffab7b', '#aab8ff', '#f992c5', '#b6c3d6']
        : ['#6940c4', '#087463', '#a3401c', '#505899', '#a0276f', '#4b596a'],
      tooltip: {...tooltip, valueFormatter: (value: unknown) => chartAmount(Number(Array.isArray(value) ? value[1] : value)),
        axisPointer: {label: {formatter: ({value}: {value: string | number}) => chartDate(typeof value === 'string' ? Date.parse(value) : value)}}},
      grid: {left: 50, right: 16, top: 44, bottom: 35},
      legend: {type: 'scroll', top: 0, textStyle: {color: axisLabel.color}},
      xAxis: {type: 'time', splitLine: {show: false}, axisLabel: {...axisLabel, formatter: (value: number) => chartDate(value)}},
      yAxis: {type: 'value', scale: true, axisLabel: {...axisLabel, formatter: (value: number) => chartAmount(value)}, splitLine},
      series: chartSeries.map((item, index) => ({type: 'line', name: item.label, showSymbol: false,
        lineStyle: {type: (['solid', 'dashed', 'dotted'] as const)[index % 3]},
        data: dates.map((day, row) => [day, item.values[row]])})),
    });
    if (setStamp) chart.getZr().on('click', event => {
      if (!chart.containPixel('grid', [event.offsetX, event.offsetY])) return;
      const stamp = chart.convertFromPixel({xAxisIndex: 0}, event.offsetX);
      if (Number.isFinite(stamp)) setStamp(timestamps[nearestObservation(timestamps, stamp, timestamp)]);
    });
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(ref.current);
    return () => { observer.disconnect(); chart.dispose(); };
  }, [dates, timestamps, hasRange, chartSeries, setStamp, theme]);

  return hasRange ? <>
    <div className="chart" ref={ref} role="img" aria-label="Comparação de desempenho com base 100"/>
    <p className="muted">Base 100 em <time dateTime={start}>{chartDate(Date.parse(start))}</time> · até <time dateTime={end}>{end && chartDate(Date.parse(end))}</time>
      {' · '}{dates.length} datas comuns</p>
    {setStamp && <>
      {selection?.stamp !== undefined && <p role="status" aria-label="Data da comparação">{selected < 0 ?
        'Sem data comum até à observação selecionada.' : <>
          <time dateTime={dates[selected]}>{chartDate(selectedDay)}</time>
          {selectedDay < selection.stamp && ' · última data comum disponível'}
        </>}</p>}
      <details className="chart-reader"><summary>Explorar datas da comparação</summary>
        <input className="chart-observation-slider" type="range" aria-label="Observação da comparação"
          aria-valuetext={selected < 0 ? 'Sem data comum selecionada' : chartDate(selectedDay)}
          min={0} max={dates.length - 1} value={Math.max(0, selected)}
          onChange={event => setStamp(timestamps[Number(event.target.value)])}/>
        {selected >= 0 && <dl>{chartSeries.map(item => <div key={item.label}><dt>{item.label}</dt>
          <dd>{chartAmount(item.values[selected])}</dd></div>)}</dl>}
      </details>
    </>}
    <details className="benchmark-methods"><summary>Base e dividendos das referências</summary>
      <ul>{series.map(item => <li key={item.label}><strong>{item.label}</strong> · {item.method ?? 'TWR diária estimada'}
        {item.dividends && ' · ' + item.dividends}{item.source && ' · ' + item.source}</li>)}</ul>
    </details>
    <details onToggle={event => setShowTable(event.currentTarget.open)}>
      <summary>Tabela da comparação</summary>
      {showTable && <div className="table-scroll" tabIndex={0} role="region" aria-label="Tabela da comparação">
        <table>
          <thead><tr><th scope="col">Data</th>{chartSeries.map(item => <th scope="col" key={item.label}>{item.label}</th>)}</tr></thead>
          <tbody>{dates.map((day, row) => <tr key={day}><th scope="row">{chartDate(Date.parse(day), false, true)}</th>
            {chartSeries.map(item => <td key={item.label}>{chartAmount(item.values[row])}</td>)}</tr>)}</tbody>
        </table>
      </div>}
    </details>
  </> : <p className="muted">Escolhe um período mais longo para comparar séries com datas em comum.</p>;
}
