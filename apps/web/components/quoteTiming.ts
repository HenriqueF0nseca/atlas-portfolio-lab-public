export function quoteObservationLag(observedAt: string, fetchedAt?: string | null, session?: string) {
  if (session !== 'open' || !fetchedAt) return;
  const lag = Date.parse(fetchedAt) - Date.parse(observedAt);
  if (!Number.isFinite(lag) || lag < 0) return;
  const minutes = Math.floor(lag / 60_000);
  return minutes ? `${minutes} min antes da consulta` : 'Menos de 1 min antes da consulta';
}
