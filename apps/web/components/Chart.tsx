'use client';
import {useEffect, useMemo, useRef, useState} from 'react';
import {init} from './chartEngine';
import {useAtlasTheme} from './AtlasTheme';
import type {KeyboardEvent} from 'react';
import {chartPoints} from './api';
import {chartAmount, chartDate, chartPeriodChange, chartTheme, nearestObservation, observationAtOrBefore,
  type ChartDateSelection, type ChartPeriodMetric} from './chartPresentation';
export type ChartMarker = {date: string; label: string};

const pointTime = ([stamp]: [number, number]) => stamp;
const chartGrids = {
  portfolio: {left: 0, right: 0, top: 18, bottom: 15},
  instrument: {left: 6, right: 28, top: 14, bottom: 9, containLabel: true},
  standard: {left: 58, right: 36, top: 25, bottom: 40},
};

export default function Chart({rows, field, currency, variant, intraday, markDailyGaps, missingDates, markers, zoomable, selection,
  periodMetric, onApplyRange}: {
  rows: Record<string, string>[]; field: string; currency: string; variant?: 'portfolio' | 'instrument'; intraday?: boolean; markDailyGaps?: boolean;
  missingDates?: string[];
  markers?: ChartMarker[];
  zoomable?: boolean;
  selection?: ChartDateSelection;
  periodMetric?: ChartPeriodMetric;
  onApplyRange?: (start: string, end: string) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chartHandle = useRef<ReturnType<typeof init> | null>(null);
  const tooltipLocked = useRef(false);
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
  const canMeasure = Boolean(periodMetric) && visible.length > 1;
  const grid = chartGrids[variant ?? 'standard'];
  const measurementKey = [zoomKey, start, size, currency, periodMetric].join(':');
  const [measurement, setMeasurement] = useState<{key: string; anchor: number; end: number}>();
  const [tapModeKey, setTapModeKey] = useState<string>();
  const tapAnchor = useRef<number | undefined>(undefined);
  const tapMode = canMeasure && tapModeKey === measurementKey;
  const measured = canMeasure && measurement?.key === measurementKey ? measurement : undefined;
  const hasMeasurement = Boolean(measured);
  const anchorPoint = measured && visible[measured.anchor];
  const targetPoint = measured && visible[measured.end];
  const selectionBounds = anchorPoint && targetPoint ? [
    Math.min(anchorPoint[0], targetPoint[0]), Math.max(anchorPoint[0], targetPoint[0]),
  ] : undefined;
  const missing = useMemo(() => (missingDates ?? []).map(day => Date.parse(day))
    .filter(stamp => Number.isFinite(stamp) && (!range || (first !== undefined && last !== undefined &&
      stamp >= first && stamp <= last))), [missingDates, first, last, range]);
  const crossesGap = selectionBounds && missing.some(stamp => stamp > selectionBounds[0] && stamp < selectionBounds[1]);
  const change = anchorPoint && targetPoint && periodMetric && !crossesGap
    ? chartPeriodChange(anchorPoint[1], targetPoint[1], periodMetric) : undefined;
  const domainStart = missing.reduce((edge, stamp) => Math.min(edge, stamp), first ?? 0);
  const domainEnd = missing.reduce((edge, stamp) => Math.max(edge, stamp), last ?? 0);
  const plotPercent = (stamp: number) => (stamp - domainStart) / (domainEnd - domainStart) * 100;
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
    for (const stamp of missing) points.push([stamp, null]);
    if (missing.length) points.sort((left, right) => left[0] - right[0]);
    const hasGaps = points.some(([, value]) => value === null);
    const chart = init(node, undefined, {renderer: 'svg'});
    chartHandle.current = chart;
    const annotations = (markers ?? []).map(marker => ({stamp: Date.parse(marker.date), label: marker.label}))
      .filter(marker => first !== undefined && last !== undefined && marker.stamp >= first && marker.stamp <= last);
    chart.setOption({
      useUTC: true,
      backgroundColor: 'transparent',
      animation: false,
      tooltip: {
        ...tooltip,
        show: !tooltipLocked.current,
        triggerOn: 'mousemove|click',
        confine: true,
        formatter: (params: unknown) => {
          const point = (params as {data: [number, number | null]}[])[0]?.data;
          if (!point || point[1] === null) return '';
          return `${chartDate(point[0], intraday, true)}\n${chartAmount(point[1], currency)}`;
        },
      },
      grid,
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
    if (!canMeasure && compact && visible.length > 1) {
      chart.getZr().on('click', event => {
        if (!chart.containPixel('grid', [event.offsetX, event.offsetY])) return;
        const stamp = chart.convertFromPixel({xAxisIndex: 0}, event.offsetX);
        if (Number.isFinite(stamp)) setStamp(visible[nearestObservation(visible, stamp, pointTime)][0]);
      });
    }
    let press: {pointer: number; x: number; anchor: number; dragged: boolean} | undefined;
    function coordinates(event: PointerEvent): [number, number] {
      const bounds = node!.getBoundingClientRect();
      return [event.clientX - bounds.left, event.clientY - bounds.top];
    }
    function closest(x: number) {
      const stamp = chart.convertFromPixel({xAxisIndex: 0}, x);
      return Number.isFinite(stamp) ? nearestObservation(visible, stamp, pointTime) : undefined;
    }
    function startDrag(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0 || press) return;
      const point = coordinates(event);
      if (!chart.containPixel('grid', point)) return;
      const anchor = closest(point[0]);
      if (anchor === undefined) return;
      press = {pointer: event.pointerId, x: event.clientX, anchor, dragged: false};
      node!.setPointerCapture(event.pointerId);
    }
    function moveDrag(event: PointerEvent) {
      if (!press || event.pointerId !== press.pointer || (!press.dragged && Math.abs(event.clientX - press.x) < 5)) return;
      if (!press.dragged) chart.dispatchAction({type: 'hideTip'});
      press.dragged = true;
      const anchor = press.anchor;
      const end = closest(coordinates(event)[0]);
      if (end === undefined) return;
      setMeasurement(previous => previous?.key === measurementKey && previous.anchor === anchor && previous.end === end
        ? previous : {key: measurementKey, anchor, end});
    }
    function finishDrag(event: PointerEvent) {
      if (!press || event.pointerId !== press.pointer) return;
      moveDrag(event);
      if (tapMode && press.dragged) {
        setTapModeKey(undefined);
      } else if (tapMode) {
        const anchor = tapAnchor.current;
        const end = press.anchor;
        if (anchor === undefined) {
          tapAnchor.current = end;
          setMeasurement({key: measurementKey, anchor: end, end});
        } else {
          setMeasurement({key: measurementKey, anchor, end});
          setTapModeKey(undefined);
        }
      } else if (!press.dragged) {
        setMeasurement(undefined);
        setStamp(visible[press.anchor][0]);
      }
      press = undefined;
    }
    function cancelDrag(event: PointerEvent) {
      if (!press || event.pointerId !== press.pointer) return;
      if (press.dragged) setMeasurement(undefined);
      press = undefined;
    }
    if (canMeasure) {
      node.addEventListener('pointerdown', startDrag);
      node.addEventListener('pointermove', moveDrag);
      node.addEventListener('pointerup', finishDrag);
      node.addEventListener('pointercancel', cancelDrag);
      node.addEventListener('lostpointercapture', cancelDrag);
    }
    const observer = new ResizeObserver(() => chart.resize());
    observer.observe(node);
    return () => {
      observer.disconnect();
      if (canMeasure) {
        node.removeEventListener('pointerdown', startDrag);
        node.removeEventListener('pointermove', moveDrag);
        node.removeEventListener('pointerup', finishDrag);
        node.removeEventListener('pointercancel', cancelDrag);
        node.removeEventListener('lostpointercapture', cancelDrag);
        if (press && node.hasPointerCapture(press.pointer)) node.releasePointerCapture(press.pointer);
      }
      chart.dispose();
      chartHandle.current = null;
    };
  }, [visible, currency, variant, grid, intraday, markDailyGaps, missing, markers, first, last, setStamp, theme, canMeasure, measurementKey, tapMode]);
  useEffect(() => {
    tooltipLocked.current = hasMeasurement;
    const chart = chartHandle.current;
    if (!chart) return;
    if (hasMeasurement) chart.dispatchAction({type: 'hideTip'});
    chart.setOption({tooltip: {show: !hasMeasurement}});
  }, [hasMeasurement]);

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
    setMeasurement(undefined);
    setTapModeKey(undefined);
    setZoom(nextSize === count ? undefined : {key: zoomKey, start: nextStart, size: nextSize});
  }

  function zoomKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (canMeasure && event.key === 'Escape') {
      setMeasurement(undefined);
      setTapModeKey(undefined);
      return;
    }
    if (canMeasure && event.shiftKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      event.preventDefault();
      setTapModeKey(undefined);
      const anchor = measured?.anchor ?? Math.max(0, index);
      const next = (measured?.end ?? anchor) + (event.key === 'ArrowLeft' ? -1 : 1);
      setMeasurement({key: measurementKey, anchor, end: Math.max(0, Math.min(visible.length - 1, next))});
      return;
    }
    if (!zoomEnabled) return;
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
    <div className="chart-range-wrapper">
      <div ref={ref} className={canMeasure ? 'chart chart-range-interactive' : 'chart'} role="img"
        aria-label={`Histórico em ${currency}, ${visible.length} observações`}
        tabIndex={zoomEnabled || canMeasure ? 0 : undefined} onKeyDown={zoomEnabled || canMeasure ? zoomKeys : undefined}
        aria-keyshortcuts={canMeasure ? 'Shift+ArrowLeft Shift+ArrowRight Escape' : undefined}
        aria-description={visible.length > 1 ? direction > 0 ? 'Sobe no período' : direction < 0 ? 'Desce no período' : 'Sem variação no período' : undefined}/>
      {anchorPoint && targetPoint && selectionBounds && !tapMode && <>
        {selectionBounds[0] !== selectionBounds[1] &&
        <div className="chart-range-overlay" aria-hidden="true" style={{inset: `${grid.top}px ${grid.right}px ${grid.bottom}px ${grid.left}px`}}>
          <div style={{left: plotPercent(selectionBounds[0]) + '%', right: 100 - plotPercent(selectionBounds[1]) + '%'}}/>
        </div>}
        <p className="chart-range-readout" role="status" aria-label="Intervalo selecionado">
          <span><time dateTime={new Date(anchorPoint[0]).toISOString()}>{chartDate(anchorPoint[0], intraday, true)}</time>
            {' → '}<time dateTime={new Date(targetPoint[0]).toISOString()}>{chartDate(targetPoint[0], intraday, true)}</time></span>
          {change === undefined ? <span>{crossesGap ? 'Intervalo com dados em falta' : 'Rentabilidade indisponível'}</span> :
            <strong className={change > 0 ? 'portfolio-gain' : change < 0 ? 'portfolio-loss' : undefined}>
              {periodMetric === 'return' ? 'Rentabilidade estimada' : periodMetric === 'price' ? 'Variação do preço' : 'Variação do valor'}{' · '}
              {periodMetric === 'price' ? <>
                {chartAmount(targetPoint[1] - anchorPoint[1], currency, {signDisplay: 'exceptZero'})}
                {' · '}{chartAmount(change, '%', {signDisplay: 'exceptZero'})}
              </> : chartAmount(change, currency, {signDisplay: 'exceptZero'})}
            </strong>}
        </p>
      </>}
    </div>
    {canMeasure && <div className="chart-range-controls">
      <small role={tapMode ? 'status' : undefined}>{tapMode ? measured
        ? 'Toca no ponto final.' : 'Toca no ponto inicial.' : 'Arrasta no gráfico para medir um intervalo.'}</small>
      <button type="button" aria-pressed={tapMode} onClick={() => {
        tapAnchor.current = undefined;
        setMeasurement(undefined);
        setTapModeKey(tapMode ? undefined : measurementKey);
      }}>{tapMode ? 'Cancelar seleção' : 'Selecionar dois pontos'}</button>
      {measured && !tapMode && <button type="button" onClick={() => setMeasurement(undefined)}>Limpar intervalo</button>}
      {onApplyRange && !tapMode && selectionBounds && selectionBounds[0] !== selectionBounds[1] &&
        <button type="button" onClick={() => onApplyRange(
          new Date(selectionBounds[0]).toISOString().slice(0, 10), new Date(selectionBounds[1]).toISOString().slice(0, 10),
        )}>Analisar intervalo medido</button>}
    </div>}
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
