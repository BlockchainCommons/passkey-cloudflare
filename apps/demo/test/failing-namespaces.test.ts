import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { overriding, rejecting } from "./failing-namespaces.ts";

describe("a namespace that fails in place of a real one", () => {
  it("rejects a call to the named method", async () => {
    const names = rejecting(env.MEMBER_NAMES, "resolve");
    await expect(names.get(names.newUniqueId()).resolve("someone")).rejects.toThrow("resolve failed");
  });

  it("takes only the names of methods its stubs have", () => {
    // @ts-expect-error The registry has no such method.
    void (() => rejecting(env.MEMBER_NAMES, "resolv"));
    // @ts-expect-error The registry has no such method.
    void (() => overriding(env.MEMBER_NAMES, { resolv: async () => null }));
    // @ts-expect-error A stub's id is not a method.
    void (() => rejecting(env.MEMBER_NAMES, "id"));
  });
});
