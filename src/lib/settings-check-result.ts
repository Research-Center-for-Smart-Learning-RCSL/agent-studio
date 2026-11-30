export type SettingsCheck =
  | { state: "ok" }
  | { state: "refused"; message: string }
  | { state: "unavailable"; message: string };

// A malformed request or an unknown model is about the settings. A rejected key, a rate limit, a quota or a
// provider outage is not, and must not send the editor off to change settings that are fine.
const SETTINGS_STATUSES = new Set([400, 404, 422]);

/**
 * Read the backend's answer. Only a 400-class answer from OpenAI is a verdict on the settings; a failed login,
 * an unknown project, a limit or an unreachable OpenAI says nothing about them.
 */
export function interpretCheck(httpStatus: number, body: unknown): SettingsCheck {
  const data = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (httpStatus !== 200) {
    return { state: "unavailable", message: typeof data.error === "string" ? data.error : `The backend answered ${httpStatus}.` };
  }
  if (data.ok === true) return { state: "ok" };
  const message = typeof data.message === "string" ? data.message : "";
  if (typeof data.status === "number") {
    const param = typeof data.param === "string" ? ` (${data.param})` : "";
    const text = message || `OpenAI answered ${data.status}${param}.`;
    return { state: SETTINGS_STATUSES.has(data.status) ? "refused" : "unavailable", message: text };
  }
  return { state: "unavailable", message: message || "The check could not be completed." };
}
