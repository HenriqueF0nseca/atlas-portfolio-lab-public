'use client';

import {useSearchParams} from 'next/navigation';

export function usePageQuery() {
  const query = useSearchParams();
  function update(values: Record<string, string | undefined>, replace = false) {
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(values)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href === window.location.href) return;
    if (replace) window.history.replaceState(null, '', url);
    else window.history.pushState(null, '', url);
  }
  return {query, update};
}
