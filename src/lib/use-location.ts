import { useEffect, useState } from 'react';

/**
 * Current `location.search`, updated on client-side navigation.
 *
 * Starts as `''` on both the server and the first client render so hydration
 * always matches; the real query string is applied in the effect below.
 */
export function useLocation(): string {
  const [search, setSearch] = useState('');
  useEffect(() => {
    setSearch(window.location.search);
    const update = () => setSearch(window.location.search);
    window.addEventListener('popstate', update);
    return () => window.removeEventListener('popstate', update);
  }, []);
  return search;
}
