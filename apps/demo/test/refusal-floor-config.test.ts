import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createPasskeys } from "passkey-cloudflare";

const configured = (refusalFloorMs: unknown) => () =>
  createPasskeys(env, {
    rp: { id: "example.com", name: "Example", origin: "https://example.com" },
    refusalFloorMs: refusalFloorMs as number,
  });

describe("the refusal floor", () => {
  it.each([
    ["not a number, as from an unset var", Number(undefined)],
    ["infinite", Infinity],
    ["negative", -1],
    ["a string", "1050"],
    ["missing", undefined],
  ])("cannot be configured %s", (_, refusalFloorMs) => {
    expect(configured(refusalFloorMs)).toThrow(RangeError);
    expect(configured(refusalFloorMs)).toThrow(/refusalFloorMs/);
  });

  it.each([
    ["zero, as the test runners use", 0],
    ["a measured floor", 1050],
  ])("can be configured as %s", (_, refusalFloorMs) => {
    expect(configured(refusalFloorMs)).not.toThrow();
  });
});
