type Environment = Record<string, string | undefined>;

function normalizedHttpOrigin(value: string, name: string): string {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    throw new Error(`${name} must be an absolute URL origin`);
  }
  if (!/^https?:$/.test(url.protocol) || url.pathname !== "/" || url.search || url.hash) {
    throw new Error(`${name} must be an http(s) origin without a path, query, or fragment`);
  }
  return url.origin;
}

function normalizedAllowedOrigin(value: string, name: string): string {
  const trimmed = value.trim();
  if (trimmed.startsWith("chrome-extension://")) {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw new Error(`${name} contains an invalid Chrome extension origin`);
    }
    const extensionId = url.hostname.toLowerCase();
    if (
      url.protocol !== "chrome-extension:" ||
      !/^[a-p]{32}$/.test(extensionId) ||
      url.username ||
      url.password ||
      url.port ||
      (url.pathname !== "" && url.pathname !== "/") ||
      url.search ||
      url.hash
    ) {
      throw new Error(`${name} Chrome extension entries must be exact chrome-extension://<32-character-id> origins`);
    }
    return `chrome-extension://${extensionId}`;
  }
  return normalizedHttpOrigin(trimmed, name);
}

export function requestLogTarget(requestUrl: string | undefined): string {
  const raw = requestUrl ?? "/";
  try {
    return new URL(raw, "http://localhost").pathname;
  } catch {
    const queryIndex = raw.indexOf("?");
    const fragmentIndex = raw.indexOf("#");
    const cutAt = [queryIndex, fragmentIndex]
      .filter((index) => index >= 0)
      .reduce((minimum, index) => Math.min(minimum, index), raw.length);
    return raw.slice(0, cutAt) || "/";
  }
}

export function resolvePublicOrigin(env: Environment, host: string, port: number): string {
  if (env.CPTR_TRANSPORT === "openai-tunnel") {
    if (host !== "127.0.0.1") throw new Error("Private tunnel requires IPv4 loopback binding");
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error("Invalid private tunnel port");
    const bearer = env.MCP_ACCESS_TOKEN?.trim();
    const liveTicket = env.CPTR_LIVE_TICKET_SECRET?.trim();
    if (!bearer || bearer.length < 32) {
      throw new Error("Private tunnel requires a strong application bearer");
    }
    if (env.PUBLIC_ORIGIN || Object.keys(env).some((key) => /^(CLOUDFLARE_ACCESS_|MCP_OAUTH_|MCP_NATIVE_OAUTH_)/.test(key) && Boolean(env[key]?.trim()))) {
      throw new Error("Private tunnel cannot be combined with public origin or edge OAuth configuration");
    }
    if (!liveTicket || liveTicket.length < 32 || liveTicket === bearer) throw new Error("Private tunnel requires a separate live ticket secret");
    return normalizedHttpOrigin(`http://127.0.0.1:${port}`, "private tunnel origin");
  }
  const configured = env.PUBLIC_ORIGIN?.trim();
  if (configured) {
    const origin = normalizedHttpOrigin(configured, "PUBLIC_ORIGIN");
    if (env.NODE_ENV === "production") {
      const url = new URL(origin);
      const hostname = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
      if (url.protocol !== "https:") throw new Error("PUBLIC_ORIGIN must use HTTPS in production");
      if (hostname === "localhost" || hostname === "::1" || hostname === "127.0.0.1" || hostname.startsWith("127.")) {
        throw new Error("PUBLIC_ORIGIN cannot be localhost in production");
      }
    }
    return origin;
  }
  if (env.NODE_ENV === "production") {
    throw new Error("PUBLIC_ORIGIN is required when NODE_ENV=production");
  }
  return normalizedHttpOrigin(`http://${host}:${port}`, "local PUBLIC_ORIGIN");
}

export function resolveAllowedOrigins(env: Environment): Set<string> {
  const configured = (env.MCP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .map((value) => normalizedAllowedOrigin(value, "MCP_ALLOWED_ORIGINS"));
  if (env.NODE_ENV === "production" && configured.length === 0) {
    throw new Error("MCP_ALLOWED_ORIGINS is required when NODE_ENV=production");
  }
  return new Set(configured);
}

export function isAllowedBrowserOrigin(origin: string | undefined, allowedOrigins: Set<string>): boolean {
  // Generic browser/device traffic requires an exact configured origin.
  return !origin || allowedOrigins.has(origin);
}

function isOpenAiWidgetOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" || url.username || url.password || url.port) return false;
    const hostname = url.hostname.toLowerCase();
    return hostname === "web-sandbox.oaiusercontent.com" || hostname.endsWith(".web-sandbox.oaiusercontent.com");
  } catch {
    return false;
  }
}

export function isAllowedMcpBrowserOrigin(origin: string | undefined, allowedOrigins: Set<string>): boolean {
  // ChatGPT Apps SDK browser traffic can reach the OAuth-protected MCP transport
  // from an OpenAI-owned sandbox origin. Keep this exception scoped to /mcp;
  // generic browser/device traffic still requires an exact configured origin.
  return !origin || allowedOrigins.has(origin) || isOpenAiWidgetOrigin(origin);
}

export function isAllowedOAuthConsentOrigin(
  origin: string | undefined,
  method: string | undefined,
  contentType: string | undefined,
  publicOrigin: string,
  allowedOrigins: Set<string>,
): boolean {
  if (!origin || origin === publicOrigin || allowedOrigins.has(origin)) return true;
  // Cloudflare Access can return the consent document in a sandboxed browsing
  // context, causing a same-flow form navigation to serialize Origin as "null".
  // Admit only the POST shape emitted by our consent form. The route still
  // requires a valid Access assertion and a short-lived signed OAuth ticket.
  return origin === "null" &&
    method === "POST" &&
    (contentType ?? "").toLowerCase().startsWith("application/x-www-form-urlencoded");
}

export function isAllowedWorkbenchBrowserOrigin(origin: string | undefined, allowedOrigins: Set<string>): boolean {
  // Apps SDK widgets execute from a ChatGPT-owned sandbox origin rather than
  // PUBLIC_ORIGIN. Live endpoints remain protected by opaque, target-bound
  // bearer tickets, so permit only the explicit allowlist plus the documented
  // OpenAI widget sandbox family here; do not widen the MCP transport policy.
  return !origin || allowedOrigins.has(origin) || isOpenAiWidgetOrigin(origin);
}

export function corsHeaders(origin: string | undefined, allowedOrigins: Set<string>): Record<string, string> {
  if (!origin || !allowedOrigins.has(origin)) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

export function mcpCorsHeaders(origin: string | undefined, allowedOrigins: Set<string>): Record<string, string> {
  if (!origin || !isAllowedMcpBrowserOrigin(origin, allowedOrigins)) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}

export function workbenchCorsHeaders(origin: string | undefined, allowedOrigins: Set<string>): Record<string, string> {
  if (!origin || !isAllowedWorkbenchBrowserOrigin(origin, allowedOrigins)) return {};
  return { "Access-Control-Allow-Origin": origin, Vary: "Origin" };
}
