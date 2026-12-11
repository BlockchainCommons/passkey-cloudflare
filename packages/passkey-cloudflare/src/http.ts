// Session transport: the `__Host-session` cookie for browsers, or an equivalent
// `Authorization: Bearer` header for other clients.

export const SESSION_COOKIE = "__Host-session";

/**
 * How a request carries its session: an `Authorization` value starting with
 * `Bearer ` (case-sensitive), a `SESSION_COOKIE` part in the `Cookie` header,
 * both, or neither. This is the session's transport over HTTP, not a WebAuthn
 * credential transport. `sessionValueFrom` takes its value by the same rules.
 */
export type SessionTransport = "none" | "bearer" | "cookie" | "both";

export function sessionTransport(request: Request): SessionTransport {
  const bearer = bearerToken(request) !== null;
  const cookie = sessionCookieValue(request) !== null;
  if (bearer && cookie) return "both";
  if (bearer) return "bearer";
  if (cookie) return "cookie";
  return "none";
}

/**
 * The session value a request carries, or null when it carries none. When a
 * request sends both, the bearer header wins (see `sessionTransport`).
 */
export function sessionValueFrom(request: Request): string | null {
  switch (sessionTransport(request)) {
    case "bearer":
    case "both":
      return bearerToken(request);
    case "cookie":
      return sessionCookieValue(request);
    case "none":
      return null;
  }
}

function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("Authorization");
  return authorization?.startsWith("Bearer ") ? authorization.slice("Bearer ".length).trim() : null;
}

function sessionCookieValue(request: Request): string | null {
  const cookie = request.headers.get("Cookie") ?? "";
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return null;
}

/**
 * The cookie carrying a session that lasts `lifetimeMs`. Apps reach it through
 * `passkeys.sessionCookie`, which passes the configured lifetime.
 */
export function sessionCookie(value: string, lifetimeMs: number): string {
  return `${SESSION_COOKIE}=${value}; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=${lifetimeMs / 1000}`;
}

export function clearedSessionCookie(): string {
  return `${SESSION_COOKIE}=; Secure; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
}
