// Uniform refusal: every refused ceremony looks the same from outside. The
// cause is kept only in the internal failure record.

export const CEREMONIES = ["register", "login", "enrol", "recover", "step-up", "rebind", "approve"] as const;

export type Ceremony = (typeof CEREMONIES)[number];

/**
 * Thrown inside a ceremony to refuse it. No response carries it; only
 * `passkey-cloudflare/testing` exports it, for tests of the runner.
 */
export class CeremonyRefusal extends Error {
  // Declared, not a constructor parameter property: Node loads this file
  // through `passkey-cloudflare/testing` and cannot strip one.
  readonly reason: string;

  constructor(reason: string) {
    super(`ceremony refused: ${reason}`);
    this.reason = reason;
  }
}

export const REFUSAL_STATUS = 400;
export const REFUSAL_BODY = '{"error":"ceremony refused"}';

/** Wait until `floorMs` has passed since `startedAt`, then return the one refusal response. */
export async function uniformRefusal(startedAt: number, floorMs: number): Promise<Response> {
  const remaining = startedAt + floorMs - Date.now();
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
  return new Response(REFUSAL_BODY, {
    status: REFUSAL_STATUS,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}
