import {useEffect, useRef, useState} from 'react';
import {api} from './api';

export function useInstrumentNames(ids: string[]) {
  const key = JSON.stringify([...new Set(ids)].sort());
  const cache = useRef(new Map<string, string>());
  const [names, setNames] = useState<Record<string, string>>({});

  useEffect(() => {
    const controller = new AbortController();
    const missing = (JSON.parse(key) as string[]).filter(id => !cache.current.has(id));
    async function loadNames() {
      for (let index = 0; !controller.signal.aborted && index < missing.length; index += 60) {
        const query = new URLSearchParams();
        missing.slice(index, index + 60).forEach(id => query.append('symbols', id));
        try {
          const result: {data: Record<string, {name: string}>} = await api('instruments/metadata?' + query, {signal: controller.signal});
          if (controller.signal.aborted) return;
          for (const [id, instrument] of Object.entries(result.data)) {
            if (instrument.name) cache.current.set(id, instrument.name);
          }
          setNames(Object.fromEntries(cache.current));
        } catch {
          // The instrument code remains visible while its name is unavailable.
        }
      }
    }
    void loadNames();
    return () => controller.abort();
  }, [key]);

  return names;
}
