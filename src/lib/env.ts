import "server-only";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

export const env = {
  get databaseUrl() {
    return required("DATABASE_URL");
  },
  /** Bearer token agent.rcsl.online presents to the runtime API. */
  get runtimeToken() {
    return required("RUNTIME_TOKEN");
  },
  /** 32-byte key, base64, for encrypting MCP credentials. */
  get secretsKey() {
    return required("SECRETS_KEY");
  },
  get rcslApi() {
    return required("RCSL_API").replace(/\/+$/, "");
  },
  /** Value of the Authorization header the RCSL data API expects. */
  get rcslAuthorization() {
    return required("RCSL_AUTHORIZATION");
  },
  /** Base URL of the OpenAI Logs Manager API (its web container's /api); Logs is hidden when unset. */
  get logsApi(): string | null {
    const value = process.env.LOGS_API?.trim();
    return value ? value.replace(/\/+$/, "") : null;
  },
  /** Shared with the Logs API (STUDIO_SERVICE_TOKEN there); never sent to a browser. */
  get logsServiceToken(): string | null {
    return process.env.LOGS_SERVICE_TOKEN?.trim() || null;
  },
  /** Base URL of the chat backend (agent.rcsl.online's API); the settings check is hidden when unset. */
  get backendApi(): string | null {
    const value = process.env.BACKEND_API?.trim();
    return value ? value.replace(/\/+$/, "") : null;
  },
  /** Where a student is sent after binding an account: the chat site, which shows the agents of their class. */
  get chatAppUrl(): string {
    return (process.env.CHAT_APP_URL?.trim() || "https://agent.rcsl.online").replace(/\/+$/, "");
  },
  /** Comma-separated emails that are always admins. */
  get adminEmails(): Set<string> {
    return new Set(
      (process.env.ADMIN_EMAILS ?? "")
        .split(",")
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    );
  },
};
