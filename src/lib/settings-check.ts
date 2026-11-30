import "server-only";
import { env } from "./env";
import type { AgentSettings } from "../db/schema";
import { interpretCheck, type SettingsCheck } from "./settings-check-result";

export function settingsCheckConfigured(): boolean {
  return env.backendApi !== null;
}

/** The settings OpenAI could refuse. Tools and instructions are never sent: the check is about the model. */
export function checkedSettings(model: string, settings: AgentSettings): Record<string, unknown> {
  const { reasoning, text, temperature, top_p, truncation } = settings;
  const picked = { model, reasoning, text, temperature, top_p, truncation };
  return Object.fromEntries(Object.entries(picked).filter(([, value]) => value !== null && value !== undefined));
}

/**
 * Ask the backend, which holds the project's key, to send OpenAI one tiny request with these settings.
 * Never throws: a backend that cannot be reached is "unavailable", which says nothing about the settings.
 */
export async function checkSettings(organization: string, project: string, model: string, settings: AgentSettings): Promise<SettingsCheck> {
  const base = env.backendApi;
  if (!base) return { state: "unavailable", message: "not configured" };
  try {
    const response = await fetch(`${base}/api/studio/check-settings`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.runtimeToken}` },
      body: JSON.stringify({ organization, project, settings: checkedSettings(model, settings) }),
      signal: AbortSignal.timeout(40_000),
      cache: "no-store",
    });
    const body = await response.json().catch(() => null);
    return interpretCheck(response.status, body);
  } catch {
    return { state: "unavailable", message: "The backend did not answer." };
  }
}
