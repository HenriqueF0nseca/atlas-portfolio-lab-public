'use client';
import {useEffect, useMemo, useRef, useState} from 'react';
import {init} from './chartEngine';
import {useAtlasTheme} from './AtlasTheme';
import type {KeyboardEvent} from 'react';
import {chartPoints} from './api';
import {chartAmount, chartDate, chartTheme, nearestObservation, observationAtOrBefore, type ChartDateSelection} from './chartPresentation';
export type ChartMarker = {date: string; label: string};

const pointTime = ([stamp]: [number, number]) => stamp;

export default function Chart({rows, field, currency, variant, intraday, markDailyGaps, missingDates, markers, zoomable, selection}: {
  rows: Record<string, string>[]; field: string; currency: string; variant?: 'portfolio' | 'instrument'; intraday?: boolean; markDailyGaps?: boolean;
  missingDates?: string[];
  markers?: ChartMarker[];
  zoomable?: boolean;
  selection?: ChartDateSelection;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const theme = useAtlasTheme();
  const observations = useMemo(() => chartPoints(rows, field), [rows, field]);
  const zoomKey = [observations[0]?.[0], observations.at(-1)?.[0], observations.length].join(':');
  const [zoom, setZoom] = useState<{key: string; start: number; size: number}>();
  const range = zoomable && zoom?.key === zoomKey ? zoom : undefined;
  const start = range?.start ?? 0;
  const size = range?.size ?? observations.length;
  const visible = useMemo(() => start === 0 && size === observations.length ? observations :
    observations.slice(start, start + size), [observations, start, size]);
  const [localStamp, setLocalStamp] = useState<number>();
  const stamp = selection ? selection.stamp : localStamp;
  const setStamp = selection?.onChange ?? setLocalStamp;
  const [showTable, setShowTable] = useState(false);
  const index = stamp === undefined ? visible.length - 1 : observationAtOrBefore(visible, stamp, pointTime);
  const observation = visible[index];
  const selectIndex = (next: number) => setStamp(visible[next]?.[0]);
  const direction = Math.sign(Number(visible.at(-1)?.[1]) - Number(visible[0]?.[1]));
  const first = visible[0]?.[0], last = visible.at(-1)?.[0];
  const zoomEnabled = zoomable && observations.length > 2;
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const {color: themeColor, axisLabel, splitLine, tooltip} = chartTheme(node);
    const compact = variant === 'portfolio';
    const instrument = variant === 'instrument';
    const showZero = !compact && currency === '%';
    const color = themeColor('--accent');
    const points: [number, number | null][] = [];
    for (const point of visible) {
      const previous = points.at(-1)?.[0];
      if (markDailyGaps && previous !== undefined && point[0] - previous > 7 * 86400000) {
        points.push([(point[0] + previous) / 2, null]);
      }
      points.push(point);
    }
    for (const day of missingDates ?? []) {
      const stamp = Date.parse(day);
      if (!range || (first !== undefined && last !== undefined && stamp >= first && stamp <= last)) points.push([stamp, null]);
    }
    if (missingDates?.length) points.sort((left, right) => left[0] - right[0]);
    const hasGaps = points.some(([, value]) => value === null);
    const chart = init(node, undefined, {renderer: 'svg'});
    const annotations = (markers ?? []).map(marker => ({stamp: Date.parse(marker.date), label: marker.label}))
      .filter(marker => first !== undefined && last !== undefined && marker.stamp >= first && marker.stamp <= last);
    chart.setOption({
      useUTC: true,
      backgroundColor: 'transparent',
      animation: false,
      tooltip: {
        ...tooltip,
        triggerOn: 'mousemove|click',
        confine: true,
        formatter: (params: unknown) => {
          const point = (params as {data: [number, number | null]}[])[0]?.data;
          if (!point || point[1] === null) return '';
          return `${chartDate(point[0], intraday, true)}\n${chartAmount(point[1], currency)}`;
        },
      },
      grid: compact ? {left: 0, right: 0, top: 18, bottom: 15} : instrument ?
        {left: 6, right: 28, top: 14, bottom: 9, containLabel: true} : {left: 58, right: 36, top: 25, bottom: 40},
      xAxis: {show: !compact, type: 'value', scale: true, min: 'dataMin', max: 'dataMax', splitLine: {show: false},
        axisLine: {onZero: false, show: !instrument}, axisTick: {show: !instrument}, axisLabel: {
        ...axisLabel, showMinLabel: true, showMaxLabel: true, formatter: (value: number) => chartDate(value, intraday),
      }},
      yAxis: {show: !compact, type: 'value', scale: true,
        axisLine: {show: !instrument}, axisTick: {show: !instrument},
        min: showZero ? ({min, max}: {min: number; max: number}) => min === 0 && max === 0 ? -1 : Math.min(min, 0) : undefined,
        max: showZero ? ({min, max}: {min: number; max: number}) => min === 0 && max === 0 ? 1 : Math.max(max, 0) : undefined,
        axisLabel: {...axisLabel, formatter: (value: number) => chartAmount(value, currency === '%' ? '%' : undefined)}, splitLine},
      series: [{name: currency, type: 'line', showSymbol: visible.length === 1 || hasGaps,
        symbolSize: (_value: unknown, {dataIndex}: {dataIndex: number}) =>
          visible.length === 1 || points[dataIndex - 1]?.[1] === null || points[dataIndex + 1]?.[1] === null ? 5 : 0,
        smooth: false, connectNulls: false,
        data: points, lineStyle: {color, width: compact || instrument ? 2.5 : 2}, itemStyle: {color},
        areaStyle: (compact || instrument) && visible.length > 1 ? {opacity: 0.18, color: {
          type: 'linear', x: 0, y: 0, x2: 0, y2: 1,
          colorStops: [{offset: 0, color}, {offset: 1, color: 'transparent'}],
        }} : undefined,
        markLine: showZero || annotations.length ? {silent: true, symbol: 'none', label: {show: false},
          lineStyle: {color: themeColor('--text-muted'), opacity: 0.75},
          data: [...(showZero ? [{yAxis: 0, lineStyle: {type: 'solid'}}] : []),
            ...annotations.map(marker => ({xAxis: marker.stamp, name: marker.label,
              label: {show: !instrument, formatter: marker.label, position: 'insideEndTop'}}))]} : undefined}],
    });
    if (compact && visible.length > 1) {
      chart.getZr().on('click', event => {
        if (!chart.containPixel('grid', [event.offsetX, event.offsetY])) return;
        const stamp = chart.convertFromPixel({xAxisIndex: 0}, event.offsetX);
        if (Number.isFinite(stamp)) setStamp(visible[nearestObservation(visible, stamp, pointTime)][0]);
      });
    }
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(node);
    return () => {observer.disconnect(); chart.dispose();};
  }, [visible, currency, variant, intraday, markDailyGaps, missingDates, markers, first, last, range, setStamp, theme]);

  function changeZoom(action: 'in' | 'out' | 'left' | 'right' | 'reset') {
    if (!zoomEnabled) return;
    const count = observations.length;
    let nextSize = size;
    let nextStart = start;
    if (action === 'reset') nextSize = count;
    if (action === 'in') nextSize = Math.max(2, Math.ceil(size / 2));
    if (action === 'out') nextSize = Math.min(count, size * 2);
    if (nextSize !== size) nextStart += Math.floor((size - nextSize) / 2);
    if (action === 'left') nextStart -= Math.max(1, Math.floor(size / 2));
    if (action === 'right') nextStart += Math.max(1, Math.floor(size / 2));
    nextStart = Math.min(Math.max(0, nextStart), count - nextSize);
    setStamp(undefined);
    setZoom(nextSize === count ? undefined : {key: zoomKey, start: nextStart, size: nextSize});
  }

  function zoomKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const action = ({'+': 'in', '=': 'in', '-': 'out', ArrowLeft: 'left', ArrowRight: 'right', Home: 'reset'} as const)
      [event.key as '+' | '=' | '-' | 'ArrowLeft' | 'ArrowRight' | 'Home'];
    if (action) {
      event.preventDefault();
      changeZoom(action);
    }
  }

  const zoomControls = zoomEnabled && <div className="chart-reader-controls" role="group" aria-label="Zoom do gráfico">
      <button type="button" disabled={size <= 2} onClick={() => changeZoom('in')}>Ampliar</button>
      <button type="button" disabled={!range} onClick={() => changeZoom('out')}>Reduzir</button>
      <button type="button" disabled={!range || start === 0} onClick={() => changeZoom('left')}>Período anterior</button>
      <button type="button" disabled={!range || start + size === observations.length} onClick={() => changeZoom('right')}>Período seguinte</button>
      <button type="button" disabled={!range} onClick={() => changeZoom('reset')}>Repor zoom</button>
    </div>;
  return <div className={variant === 'instrument' ? 'chart-with-reader asset-price-chart' : 'chart-with-reader'}>
    {variant === 'portfolio' && stamp !== undefined && observation && visible.length > 1 &&
      <p className="chart-selected-observation" role="status" aria-label="Observação selecionada">
        {chartDate(observation[0], intraday, true)} · <strong>{chartAmount(observation[1], currency)}</strong>
      </p>}
    <div ref={ref} className="chart" role="img" aria-label={`Histórico em ${currency}, ${visible.length} observações`}
      tabIndex={zoomEnabled ? 0 : undefined} onKeyDown={zoomEnabled ? zoomKeys : undefined}
      aria-description={visible.length > 1 ? direction > 0 ? 'Sobe no período' : direction < 0 ? 'Desce no período' : 'Sem variação no período' : undefined}/>
    {!variant && zoomControls}
    {visible.length > 0 && <details className="chart-reader">
      <summary>Explorar pontos do gráfico</summary>
      {variant && zoomControls}
      <p role="status">{observation ? <>{index + 1} de {visible.length} · {chartDate(observation[0], intraday, true)} · <strong>{chartAmount(observation[1], currency)}</strong></> :
        'Sem observação na data selecionada ou antes dela.'}</p>
      {variant === 'portfolio' && visible.length > 1 &&
        <input className="chart-observation-slider" type="range" aria-label="Observação do gráfico"
          aria-valuetext={observation ? `${chartDate(observation[0], intraday, true)} · ${chartAmount(observation[1], currency)}` : 'Sem observação selecionada'}
          min={0} max={visible.length - 1} value={Math.max(0, index)} onChange={event => selectIndex(Number(event.target.value))}/>}
      {visible.length > 1 && <div className="chart-reader-controls">
        <button type="button" disabled={index === 0} onClick={() => selectIndex(0)}>Primeiro</button>
        <button type="button" disabled={index <= 0} onClick={() => selectIndex(index - 1)}>Anterior</button>
        <button type="button" disabled={index === visible.length - 1} onClick={() => selectIndex(index + 1)}>Seguinte</button>
        <button type="button" disabled={index === visible.length - 1} onClick={() => selectIndex(visible.length - 1)}>Último</button>
      </div>}
      <details onToggle={event => setShowTable(event.currentTarget.open)}>
        <summary>Tabela de observações</summary>
        {showTable && <div className="table-scroll" tabIndex={0} role="region" aria-label="Tabela de observações">
          <table>
            <thead><tr><th scope="col">Data</th><th scope="col">Valor ({currency})</th></tr></thead>
            <tbody>{visible.map(([stamp, value]) => <tr key={stamp}>
              <th scope="row">{chartDate(stamp, intraday, true)}</th><td>{chartAmount(value, currency)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
      </details>
    </details>}
  </div>;
}
