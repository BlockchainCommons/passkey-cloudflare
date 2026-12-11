import { sessionTransport, sessionValueFrom, type SessionTransport } from "passkey-cloudflare";
import { describe, expect, it } from "vitest";

// A request carries its session as an `Authorization: Bearer` header or as the
// `__Host-session` cookie. One parser in the library decides which arrived;
// the demo's route gate reads it for its both-sent refusal and its Origin
// exemption, and `sessionValueFrom` takes the value from it. Each row runs
// through both, so the two cannot drift apart.

const rows: { name: string; headers: Record<string, string>; transport: SessionTransport; value: string | null }[] = [
  { name: "no headers", headers: {}, transport: "none", value: null },
  { name: "bearer only", headers: { Authorization: "Bearer abc" }, transport: "bearer", value: "abc" },
  { name: "cookie only", headers: { Cookie: "__Host-session=def" }, transport: "cookie", value: "def" },
  {
    name: "both",
    headers: { Authorization: "Bearer abc", Cookie: "other=1; __Host-session=def" },
    transport: "both",
    value: "abc",
  },
  // HTTP strips a header value's trailing spaces and tabs, so `Bearer ` with no
  // token arrives as `Bearer`, which does not start with `Bearer `.
  { name: "bearer with no token", headers: { Authorization: "Bearer " }, transport: "none", value: null },
  // A form feed is not HTTP whitespace, so it survives; the token's trim empties it.
  { name: "bearer with a blank token", headers: { Authorization: "Bearer \f" }, transport: "bearer", value: "" },
  { name: "cookie part with no =", headers: { Cookie: "a=1; __Host-session" }, transport: "cookie", value: "" },
  { name: "lowercase bearer alone", headers: { Authorization: "bearer x" }, transport: "none", value: null },
  { name: "lowercase cookie name alone", headers: { Cookie: "__host-session=def" }, transport: "none", value: null },
  { name: "unrelated cookie alone", headers: { Cookie: "theme=dark" }, transport: "none", value: null },
];

describe("how a request carries its session", () => {
  it.each(rows)("$name", ({ headers, transport, value }) => {
    const request = new Request("https://example.com/", { headers });
    const found = sessionTransport(request);
    const taken = sessionValueFrom(request);
    expect(found).toBe(transport);
    expect(taken).toBe(value);
    // A value exactly when a session arrived, and the bearer's when both did.
    expect(taken === null).toBe(found === "none");
    if (found === "both") expect(taken).toBe(headers.Authorization!.slice("Bearer ".length));
  });
});
