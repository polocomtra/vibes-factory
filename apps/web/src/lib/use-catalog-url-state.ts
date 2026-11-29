"use client";

import { useEffect, useRef, useState } from "react";

type CatalogState = Record<string, string>;

/** Keeps catalog filters addressable and restores them when browser history returns to the page. */
export function useCatalogUrlState<T extends CatalogState>(defaults: T) {
  const defaultsRef = useRef(defaults);
  const [state, setState] = useState<T>(defaults);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const read = () => {
      const params = new URLSearchParams(window.location.search);
      const next: CatalogState = { ...defaultsRef.current };
      for (const key of Object.keys(defaultsRef.current)) {
        const value = params.get(key);
        if (value !== null) next[key] = value;
      }
      setState(next as T);
      setReady(true);
    };
    read();
    window.addEventListener("popstate", read);
    return () => window.removeEventListener("popstate", read);
  }, []);

  useEffect(() => {
    if (!ready) return;
    const url = new URL(window.location.href);
    for (const [key, value] of Object.entries(state)) {
      if (!value || value === defaultsRef.current[key]) url.searchParams.delete(key);
      else url.searchParams.set(key, value);
    }
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [ready, state]);

  return [state, setState, ready] as const;
}
