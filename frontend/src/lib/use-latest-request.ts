import { useCallback, useRef } from "react";

/**
 * Keep a slow old response from replacing a newer one. Call `begin` when a request starts, and use
 * its result only while the returned function is true.
 */
export function useLatestRequest() {
  const latest = useRef<Record<string, number>>({});
  return useCallback((name: string) => {
    const id = (latest.current[name] ?? 0) + 1;
    latest.current[name] = id;
    return () => latest.current[name] === id;
  }, []);
}
