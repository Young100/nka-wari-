import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeAppError } from '../utils/errors.ts';

interface UseAsyncActionOptions {
  fallbackError?: string;
}

export function useAsyncAction(options?: UseAsyncActionOptions) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const run = useCallback(
    async <T,>(task: () => Promise<T> | T): Promise<{ ok: true; data: T } | { ok: false; error: string }> => {
      if (inFlightRef.current) {
        return { ok: false, error: 'Une opération est déjà en cours.' };
      }

      inFlightRef.current = true;
      if (mountedRef.current) {
        setLoading(true);
        setError(null);
      }

      try {
        const data = await task();
        return { ok: true, data };
      } catch (err: unknown) {
        const normalized = normalizeAppError(err, options?.fallbackError);
        if (mountedRef.current) {
          setError(normalized.message);
        }
        return { ok: false, error: normalized.message };
      } finally {
        inFlightRef.current = false;
        if (mountedRef.current) {
          setLoading(false);
        }
      }
    },
    [options?.fallbackError]
  );

  return {
    loading,
    error,
    setError,
    clearError,
    run,
    isLocked: () => inFlightRef.current,
  };
}
