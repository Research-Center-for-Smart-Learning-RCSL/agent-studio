export type SettingsCheck =
  | { state: "ok" }
  | { state: "refused"; message: string }
  | { state: "unavailable"; message: string };

/**
 * Read the backend's answer. Only an answer from OpenAI that carries a status is a verdict on the settings; a failed
 * login, an unknown project or an unreachable OpenAI says nothing about them.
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
    return { state: "refused", message: message || `OpenAI answered ${data.status}${param}.` };
  }
  return { state: "unavailable", message: message || "The check could not be completed." };
}
