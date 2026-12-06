import {describe, expect, it} from 'vitest';
import {quoteObservationLag} from './quoteTiming';

describe('lag between a quote and its provider fetch', () => {
  const observed = '2026-01-05T15:00:00Z';
  it('uses the fetch timestamp and distinguishes sub-minute observations', () => {
    expect(quoteObservationLag(observed, '2026-01-05T15:00:35Z', 'open')).toBe('Menos de 1 min antes da consulta');
    expect(quoteObservationLag(observed, '2026-01-05T15:19:59Z', 'open')).toBe('19 min antes da consulta');
  });
  it('omits the measurement outside sessions or without valid timestamps', () => {
    expect(quoteObservationLag(observed, '2026-01-06T15:00:00Z', 'closed')).toBeUndefined();
    expect(quoteObservationLag(observed, 'invalid', 'open')).toBeUndefined();
    expect(quoteObservationLag(observed, '2026-01-05T14:00:00Z', 'open')).toBeUndefined();
  });
});
