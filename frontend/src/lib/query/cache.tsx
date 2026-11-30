"use client";

import React, { createContext, useContext, useEffect, useMemo, useState } from "react";

type CacheEntry<T> = {
  data?: T;
  error?: unknown;
  updatedAt: number;
  promise?: Promise<T>;
};

export const queryCache = new Map<string, CacheEntry<unknown>>();
const keyEpochs = new Map<string, number>();
let globalEpoch = 0;

function getKeyEpoch(key: string): number {
  return globalEpoch + (keyEpochs.get(key) ?? 0);
}

function bumpKeyEpoch(key: string): void {
  keyEpochs.set(key, (keyEpochs.get(key) ?? 0) + 1);
}

type QueryProviderValue = {
  invalidate: (prefix?: string) => void;
  setQueryData: <T>(queryKey: any[], updater: T | ((prev: T | undefined) => T)) => void;
};

function invalidateCache(prefix?: string) {
  if (!prefix) {
    globalEpoch += 1;
    queryCache.clear();
    return;
  }

  bumpKeyEpoch(prefix);
  for (const key of Array.from(queryCache.keys())) {
    if (key.startsWith(prefix)) {
      bumpKeyEpoch(key);
      queryCache.delete(key);
    }
  }
}

function setCacheQueryData<T>(
  queryKey: any[],
  updater: T | ((prev: T | undefined) => T),
) {
  const key = JSON.stringify(queryKey);
  bumpKeyEpoch(key);
  const existing = queryCache.get(key) as CacheEntry<T> | undefined;
  const nextData =
    typeof updater === "function"
      ? (updater as (prev: T | undefined) => T)(existing?.data)
      : updater;

  queryCache.set(key, {
    data: nextData,
    error: undefined,
    updatedAt: Date.now(),
  });
}

const QueryContext = createContext<QueryProviderValue>({
  invalidate: invalidateCache,
  setQueryData: setCacheQueryData,
});

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const value = useMemo<QueryProviderValue>(
    () => ({
      invalidate: invalidateCache,
      setQueryData: setCacheQueryData,
    }),
    [],
  );

  return <QueryContext.Provider value={value}>{children}</QueryContext.Provider>;
}

export function useQueryCache() {
  return useContext(QueryContext);
}

export function useCachedQuery<T>({
  queryKey,
  queryFn,
  staleTime = 0,
  enabled = true,
}: {
  queryKey: any[];
  queryFn: () => Promise<T>;
  staleTime?: number;
  enabled?: boolean;
}) {
  const key = JSON.stringify(queryKey);
  const initialEntry = queryCache.get(key) as CacheEntry<T> | undefined;
  const isFresh =
    initialEntry &&
    initialEntry.updatedAt > 0 &&
    Date.now() - initialEntry.updatedAt < staleTime;

  const [data, setData] = useState<T | undefined>(
    isFresh ? initialEntry?.data : undefined,
  );
  const [error, setError] = useState<unknown>(initialEntry?.error);
  const [isLoading, setIsLoading] = useState<boolean>(enabled && !isFresh);

  const queryFnRef = React.useRef(queryFn);
  queryFnRef.current = queryFn;
  const activeKeyRef = React.useRef(key);
  activeKeyRef.current = key;

  useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }

    const cached = queryCache.get(key) as CacheEntry<T> | undefined;
    const fresh =
      cached &&
      cached.updatedAt > 0 &&
      Date.now() - cached.updatedAt < staleTime &&
      cached.data !== undefined;

    if (fresh) {
      setData(cached.data);
      setError(cached.error);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    const startEpoch = getKeyEpoch(key);

    const pendingPromise =
      cached?.promise ??
      queryFnRef.current().then((result) => {
        // Never re-populate the cache with stale data if invalidated or mutated in-flight
        if (getKeyEpoch(key) === startEpoch) {
          queryCache.set(key, {
            data: result,
            error: undefined,
            updatedAt: Date.now(),
          });
        }
        return result;
      });

    if (!cached?.promise) {
      queryCache.set(key, {
        ...cached,
        promise: pendingPromise,
        updatedAt: cached?.updatedAt ?? 0,
      });
    }

    pendingPromise
      .then((result) => {
        if (cancelled || getKeyEpoch(key) !== startEpoch) return;
        setData(result);
        setError(undefined);
        setIsLoading(false);
      })
      .catch((err) => {
        if (getKeyEpoch(key) === startEpoch) {
          queryCache.set(key, {
            data: undefined,
            error: err,
            updatedAt: Date.now(),
          });
        }
        if (cancelled || getKeyEpoch(key) !== startEpoch) return;
        setError(err);
        setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [enabled, key, staleTime]);

  return {
    data,
    error,
    isLoading,
    refetch: async (options?: { silent?: boolean }) => {
      const refetchKey = key;
      const silent = Boolean(options?.silent);
      const startEpoch = getKeyEpoch(refetchKey);
      if (!silent) {
        setIsLoading(true);
      }
      try {
        const result = await queryFnRef.current();
        if (getKeyEpoch(refetchKey) !== startEpoch) return;
        queryCache.set(refetchKey, {
          data: result,
          error: undefined,
          updatedAt: Date.now(),
        });
        if (activeKeyRef.current !== refetchKey) return;
        setData(result);
        setError(undefined);
      } catch (err) {
        if (activeKeyRef.current !== refetchKey || getKeyEpoch(refetchKey) !== startEpoch) {
          return;
        }
        if (!silent) {
          setError(err);
        }
      } finally {
        if (!silent && activeKeyRef.current === refetchKey) {
          setIsLoading(false);
        }
      }
    },
  };
}
