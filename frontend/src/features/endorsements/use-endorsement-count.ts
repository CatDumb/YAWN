import { useEffect, useState } from "react";

import { apiFetch } from "../../lib/api";
import { ENDORSEMENTS_EVENT } from "./api";

/** Requests waiting for the signed-in user's answer. */
export function useEndorsementCount(signedIn: boolean) {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!signedIn) return;
    const refresh = () => {
      void apiFetch("/api/v1/endorsements/count/")
        .then(async (response) => {
          if (!response.ok) return;
          const body = (await response.json()) as { count?: number };
          setCount(body.count ?? 0);
        })
        .catch(() => setCount(0));
    };
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener(ENDORSEMENTS_EVENT, refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(ENDORSEMENTS_EVENT, refresh);
    };
  }, [signedIn]);
  return count;
}
