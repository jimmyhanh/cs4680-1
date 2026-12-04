import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError, type Json } from './api';

/** Fetches a resource and exposes reload; errors are kept for display, never swallowed. */
export function useResource<T>(url: string | null): { data: T | null; error: ApiError | null; loading: boolean; reload: () => Promise<void>; setData: (d: T) => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(Boolean(url));
  const reload = useCallback(async () => {
    if (!url) return;
    setLoading(true);
    try {
      setData(await api.get<T>(url));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'network', String(e)));
    } finally {
      setLoading(false);
    }
  }, [url]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}

/** Subscribes to the server's live production events (Server-Sent Events). */
export function useStudioEvents(onEvent: (e: Json) => void): boolean {
  const ref = useRef(onEvent);
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    ref.current = onEvent;
  }, [onEvent]);
  useEffect(() => {
    const es = new EventSource('/api/events');
    es.onopen = () => setConnected(true);
    es.onerror = () => setConnected(false);
    es.onmessage = (m) => {
      try {
        ref.current(JSON.parse(m.data as string) as Json);
      } catch {
        /* ignore malformed event */
      }
    };
    return () => es.close();
  }, []);
  return connected;
}

/** Runs a mutation, tracking busy state and the last error for inline display. */
export function useAction(): { busy: boolean; error: ApiError | null; run: <T>(fn: () => Promise<T>) => Promise<T | undefined>; clear: () => void } {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ApiError | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>) => {
    setBusy(true);
    setError(null);
    try {
      return await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'network', String(e)));
      return undefined;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clear: () => setError(null) };
}
