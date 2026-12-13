"use client";

import { useEffect, useState } from "react";
import type { RegistryDrift } from "@/lib/registry-drift";

export type DriftState = { drift: RegistryDrift | null; failed: boolean; reload: () => void };

/**
 * The registry keys Studio holds no copy of, read once when an administrator opens the admin page and again on demand.
 * A failed read is distinct from an empty queue so the review can offer a retry.
 */
export function useRegistryDrift(enabled: boolean): DriftState {
  const [drift, setDrift] = useState<RegistryDrift | null>(null);
  const [failed, setFailed] = useState(false);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let current = true;
    fetch("/api/admin/registry-drift", { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<RegistryDrift>) : Promise.reject(new Error(String(response.status)))))
      .then((data) => {
        if (current) {
          setDrift(data);
          setFailed(false);
        }
      })
      .catch(() => {
        if (current) {
          setDrift(null);
          setFailed(true);
        }
      });
    return () => {
      current = false;
    };
  }, [enabled, reload]);

  return {
    drift,
    failed,
    reload: () => {
      setFailed(false);
      setReload((n) => n + 1);
    },
  };
}
