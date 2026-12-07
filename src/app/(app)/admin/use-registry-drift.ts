"use client";

import { useEffect, useState } from "react";
import type { RegistryDrift } from "@/lib/registry-drift";

export type DriftState = { drift: RegistryDrift | null; reload: () => void };

/**
 * The registry keys Studio holds no copy of, read once when an administrator opens the admin page and again on demand.
 * A registry that cannot be read leaves it null, and the keys tab already says so.
 */
export function useRegistryDrift(enabled: boolean): DriftState {
  const [drift, setDrift] = useState<RegistryDrift | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    fetch("/api/admin/registry-drift", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<RegistryDrift>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        if (current) setDrift(data);
      })
      .catch(() => {
        if (current) setDrift(null);
      });
    return () => {
      current = false;
    };
  }, [enabled, reload]);

  return { drift, reload: () => setReload((n) => n + 1) };
}
