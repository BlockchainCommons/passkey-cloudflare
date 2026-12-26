import {
  PasskeyError,
  REFUSAL_BODY,
  REFUSAL_STATUS,
  type Ceremony,
  type RateLimits,
  type RecordId,
} from "passkey-cloudflare";
import {
  CEREMONIES,
  CeremonyRefusal,
  REFUSAL_POLICY,
  hashSourceIp,
  missingSourceWarning,
  refusalRunner,
  type RefusalPolicyRow,
  type RefusalRunnerParts,
} from "passkey-cloudflare/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The refusal policy: the throttles and checks each ceremony step passes
// before its work runs, and which refusals are recorded, one row per step,
// read by one runner. The runner is driven here with stub parts that count
// their calls; the app-level suites drive it through the real ones.

describe("the refusal policy table", () => {
  it("has a ceremony row and an options row for every ceremony, and a name-check row", () => {
    expect(CEREMONIES).toHaveLength(7);
    for (const ceremony of CEREMONIES) {
      expect(REFUSAL_POLICY.ceremonies[ceremony], `${ceremony} ceremony row`).toBeDefined();
      expect(REFUSAL_POLICY.options[ceremony], `${ceremony} options row`).toBeDefined();
    }
    expect(REFUSAL_POLICY.nameCheck).toBeDefined();
  });
});

const SOURCE = "203.0.113.7";
const NOW = 1_000_000;

it("hashes a source address with SHA-256 under its own prefix", async () => {
  // printf 'source:203.0.113.7' | shasum -a 256
  expect(await hashSourceIp(SOURCE)).toBe("c2b4dfd6acd1c4b5149b406e749712b7ba394abbd589f9bfee9d92b827586092");
});

/** Each limit distinct, so a hit shows which key its row named. */
const LIMITS: RateLimits = {
  ceremonyPerSource: { limit: 1, windowMs: 1 },
  ceremonyGlobal: { limit: 2, windowMs: 2 },
  optionsPerSource: { limit: 3, windowMs: 3 },
  nameCheckPerSource: { limit: 4, windowMs: 4 },
  recoverPerSource: { limit: 5, windowMs: 5 },
};

/** The stub hash: readable, so an assertion names what was hashed. */
const hashOf = (data: string) => `hash(${data})`;
const SOURCE_HASH = hashOf(`source:${SOURCE}`);

interface Stub {
  parts: RefusalRunnerParts;
  /** Every call to a part, in order. */
  calls: string[];
  hashes: string[];
  hits: { bucket: string; limit: RateLimits[keyof RateLimits] }[];
  recorded: { recordId?: string; ceremony: Ceremony; cause: string; sourceHash: string }[];
  /** Buckets that are full. */
  full: Set<string>;
  /** Set to make the RP ID check refuse. */
  rpIdChanged: boolean;
}

function stub(): Stub {
  const s: Stub = {
    calls: [],
    hashes: [],
    hits: [],
    recorded: [],
    full: new Set(),
    rpIdChanged: false,
    parts: {
      sha256Hex: async (data) => {
        s.calls.push("hash");
        s.hashes.push(String(data));
        return hashOf(String(data));
      },
      limiter: (bucket) => ({
        hit: async (limit, now) => {
          expect(now).toBe(NOW);
          s.calls.push(`hit ${bucket}`);
          s.hits.push({ bucket, limit });
          return !s.full.has(bucket);
        },
      }),
      limits: LIMITS,
      checkRelyingParty: async (ceremony) => {
        s.calls.push(`rp ${ceremony}`);
        if (s.rpIdChanged) throw new CeremonyRefusal("rp-id-changed");
      },
      recordFailure: async (trail, failure) => {
        s.calls.push("record");
        expect(failure.at).toBe(NOW);
        s.recorded.push({
          ...(trail.recordId ? { recordId: trail.recordId } : {}),
          ceremony: failure.ceremony,
          cause: failure.cause,
          sourceHash: failure.sourceHash,
        });
      },
      refusalFloorMs: 0,
    },
  };
  return s;
}

function context(sourceIp: string | null = SOURCE) {
  return { startedAt: Date.now(), now: NOW, sourceIp, userAgent: "test" };
}

/** Run a row whose work records a call and returns "done". */
async function runRow(s: Stub, row: RefusalPolicyRow, sourceIp: string | null = SOURCE) {
  return refusalRunner(s.parts)(context(sourceIp), row, async () => {
    s.calls.push("work");
    return "done";
  });
}

/** Run a row whose work throws. */
async function runThrowing(s: Stub, row: RefusalPolicyRow, error: unknown) {
  return refusalRunner(s.parts)(context(), row, async () => {
    throw error;
  });
}

const { ceremonies, options, nameCheck } = REFUSAL_POLICY;

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  missingSourceWarning.logged = false;
});

describe("the refusal policy runner", () => {
  it("runs the work once every check passes, and returns its value", async () => {
    const s = stub();
    const outcome = await runRow(s, ceremonies.login);
    expect(outcome).toEqual({ ok: true, value: "done" });
    expect(s.recorded).toEqual([]);
  });

  it("gives the work the trail and the source hash", async () => {
    const s = stub();
    const seen: string[] = [];
    await refusalRunner(s.parts)(context(), ceremonies.recover, async (trail, sourceHash) => {
      seen.push(sourceHash);
      trail.recordId = "the-record" as RecordId;
      throw new CeremonyRefusal("wrong-code");
    });
    expect(seen).toEqual([SOURCE_HASH]);
    expect(s.recorded).toEqual([
      { recordId: "the-record", ceremony: "recover", cause: "wrong-code", sourceHash: SOURCE_HASH },
    ]);
  });

  it("answers a refusal with the uniform refusal", async () => {
    const s = stub();
    const outcome = await runThrowing(s, ceremonies.login, new CeremonyRefusal("bad-signature"));
    expect(outcome.ok).toBe(false);
    if (outcome.ok) return;
    expect(outcome.response.status).toBe(REFUSAL_STATUS);
    expect(await outcome.response.text()).toBe(REFUSAL_BODY);
  });

  it("lets a PasskeyError pass through, unrecorded", async () => {
    for (const row of [ceremonies.enrol, options.enrol, nameCheck]) {
      const s = stub();
      await expect(runThrowing(s, row, new PasskeyError("not-logged-in"))).rejects.toBeInstanceOf(PasskeyError);
      expect(s.recorded).toEqual([]);
    }
  });

  it("checks in order: source, RP ID, per-source, global, recover, then the work", async () => {
    const s = stub();
    await runRow(s, ceremonies.recover);
    expect(s.calls).toEqual([
      "hash",
      "rp recover",
      `hit ceremony:${SOURCE_HASH}`,
      "hit ceremony:global",
      `hit recover:${SOURCE_HASH}`,
      "work",
    ]);
  });

  it("makes the hash, RP ID and limiter calls each step's row names, when it passes", async () => {
    const steps: [RefusalPolicyRow, string[]][] = [
      [ceremonies.register, ["rp register", `hit ceremony:${SOURCE_HASH}`, "hit ceremony:global"]],
      [ceremonies.login, ["rp login", `hit ceremony:${SOURCE_HASH}`, "hit ceremony:global"]],
      [
        ceremonies.recover,
        ["rp recover", `hit ceremony:${SOURCE_HASH}`, "hit ceremony:global", `hit recover:${SOURCE_HASH}`],
      ],
      [ceremonies.rebind, ["rp rebind", `hit ceremony:${SOURCE_HASH}`, "hit ceremony:global"]],
      [ceremonies["step-up"], ["rp step-up", `hit ceremony:${SOURCE_HASH}`]],
      [ceremonies.approve, ["rp approve", `hit ceremony:${SOURCE_HASH}`]],
      [ceremonies.enrol, ["rp enrol", `hit ceremony:${SOURCE_HASH}`]],
      [options.register, [`hit options:${SOURCE_HASH}`]],
      [options.login, [`hit options:${SOURCE_HASH}`]],
      [options.recover, [`hit options:${SOURCE_HASH}`]],
      [options.rebind, [`hit options:${SOURCE_HASH}`]],
      [options["step-up"], []],
      [options.approve, []],
      [options.enrol, []],
      [nameCheck, [`hit name-check:${SOURCE_HASH}`]],
    ];
    expect(steps).toHaveLength(2 * CEREMONIES.length + 1);
    for (const [row, checks] of steps) {
      const s = stub();
      await runRow(s, row);
      expect(s.calls, row.recordedUnder).toEqual(["hash", ...checks, "work"]);
    }
  });

  describe("recorded under", () => {
    it("records a refusal under the row's ceremony, and names it in the log", async () => {
      const s = stub();
      await runThrowing(s, nameCheck, new Error("boom"));
      expect(s.recorded.map((r) => r.ceremony)).toEqual(["register"]);
      expect(logged).toHaveBeenCalledWith("passkey register options failed; refusing them", expect.any(Error));

      const flipped = stub();
      await runThrowing(flipped, { ...nameCheck, recordedUnder: "login" }, new Error("boom"));
      expect(flipped.recorded.map((r) => r.ceremony)).toEqual(["login"]);
    });
  });

  describe("per-source limit", () => {
    it("hits the row's bucket, keyed by the source hash, with the row's limit", async () => {
      const s = stub();
      await runRow(s, nameCheck);
      expect(s.hits).toEqual([{ bucket: `name-check:${SOURCE_HASH}`, limit: LIMITS.nameCheckPerSource }]);

      const flipped = stub();
      await runRow(flipped, { ...nameCheck, perSource: { bucket: "options", limit: "optionsPerSource" } });
      expect(flipped.hits).toEqual([{ bucket: `options:${SOURCE_HASH}`, limit: LIMITS.optionsPerSource }]);
    });

    it("hits no per-source bucket when the row has none", async () => {
      const s = stub();
      await runRow(s, options.approve);
      expect(s.hits).toEqual([]);

      const flipped = stub();
      await runRow(flipped, { ...options.approve, perSource: { bucket: "options", limit: "optionsPerSource" } });
      expect(flipped.hits).toEqual([{ bucket: `options:${SOURCE_HASH}`, limit: LIMITS.optionsPerSource }]);
    });
  });

  describe("ceremonyGlobal", () => {
    it("hits the global bucket only when the row says so", async () => {
      const s = stub();
      await runRow(s, ceremonies.login);
      expect(s.hits).toContainEqual({ bucket: "ceremony:global", limit: LIMITS.ceremonyGlobal });

      const flipped = stub();
      await runRow(flipped, { ...ceremonies.login, ceremonyGlobal: false });
      expect(flipped.hits.map((h) => h.bucket)).not.toContain("ceremony:global");
    });
  });

  describe("recoverPerSource", () => {
    it("hits the recover bucket only when the row says so", async () => {
      const s = stub();
      await runRow(s, ceremonies.login);
      expect(s.hits.map((h) => h.bucket)).not.toContain(`recover:${SOURCE_HASH}`);

      const flipped = stub();
      await runRow(flipped, { ...ceremonies.login, recoverPerSource: true });
      expect(flipped.hits).toContainEqual({ bucket: `recover:${SOURCE_HASH}`, limit: LIMITS.recoverPerSource });
    });
  });

  describe("RP ID check", () => {
    it("refuses a ceremony whose RP ID changed before any throttle, recording why", async () => {
      const s = stub();
      s.rpIdChanged = true;
      const outcome = await runRow(s, ceremonies.login);
      expect(outcome.ok).toBe(false);
      expect(s.calls).toEqual(["hash", "rp login", "record"]);
      expect(s.recorded).toEqual([{ ceremony: "login", cause: "rp-id-changed", sourceHash: SOURCE_HASH }]);

      const flipped = stub();
      flipped.rpIdChanged = true;
      expect(await runRow(flipped, { ...ceremonies.login, checksRelyingParty: false })).toEqual({
        ok: true,
        value: "done",
      });
    });

    it("does not check an options request's RP ID", async () => {
      const s = stub();
      await runRow(s, options.login);
      expect(s.calls.filter((c) => c.startsWith("rp "))).toEqual([]);

      const flipped = stub();
      await runRow(flipped, { ...options.login, checksRelyingParty: true });
      expect(flipped.calls.filter((c) => c.startsWith("rp "))).toEqual(["rp login"]);
    });
  });

  describe("missing source address", () => {
    it("records a ceremony as source-unknown, under the hash of an empty source", async () => {
      const s = stub();
      const outcome = await runRow(s, ceremonies.rebind, null);
      expect(outcome.ok).toBe(false);
      expect(s.calls).toEqual(["hash", "record"]);
      expect(s.hashes).toEqual(["source:"]);
      expect(s.recorded).toEqual([{ ceremony: "rebind", cause: "source-unknown", sourceHash: hashOf("source:") }]);

      const flipped = stub();
      await runRow(flipped, { ...ceremonies.rebind, missingSource: "refuse" }, null);
      expect(flipped.calls).toEqual([]);
    });

    it("refuses options and the name check before hashing, calling no limiter and recording nothing", async () => {
      for (const row of [options.login, options.enrol, nameCheck]) {
        const s = stub();
        const outcome = await runRow(s, row, null);
        expect(outcome.ok).toBe(false);
        expect(s.calls).toEqual([]);
      }

      const flipped = stub();
      await runRow(flipped, { ...nameCheck, missingSource: "record" }, null);
      expect(flipped.recorded).toEqual([
        { ceremony: "register", cause: "source-unknown", sourceHash: hashOf("source:") },
      ]);
    });

    it("logs the missing source once per isolate", async () => {
      await runRow(stub(), nameCheck, null);
      await runRow(stub(), ceremonies.login, null);
      expect(logged).toHaveBeenCalledTimes(1);
      expect(logged).toHaveBeenCalledWith(
        "passkey register refused: the request has no source address, so every ceremony and options request is refused; set sourceOf in the passkey config to read it",
      );
    });
  });

  describe("throttle refusal", () => {
    it("records a ceremony refused by a full bucket as rate-limited, without running the work", async () => {
      const s = stub();
      s.full.add("ceremony:global");
      const outcome = await runRow(s, ceremonies.register);
      expect(outcome.ok).toBe(false);
      expect(s.calls).not.toContain("work");
      expect(s.recorded).toEqual([{ ceremony: "register", cause: "rate-limited", sourceHash: SOURCE_HASH }]);

      const flipped = stub();
      flipped.full.add("ceremony:global");
      await runRow(flipped, { ...ceremonies.register, throttleRefusal: "refuse" });
      expect(flipped.recorded).toEqual([]);
    });

    it("refuses options past their limit unrecorded, without running the work", async () => {
      const s = stub();
      s.full.add(`options:${SOURCE_HASH}`);
      const outcome = await runRow(s, options.recover);
      expect(outcome.ok).toBe(false);
      expect(s.calls).toEqual(["hash", `hit options:${SOURCE_HASH}`]);

      const flipped = stub();
      flipped.full.add(`options:${SOURCE_HASH}`);
      await runRow(flipped, { ...options.recover, throttleRefusal: "record" });
      expect(flipped.recorded).toEqual([{ ceremony: "recover", cause: "rate-limited", sourceHash: SOURCE_HASH }]);
    });
  });

  describe("a refusal from the work", () => {
    it("is recorded with its own reason for a ceremony", async () => {
      const s = stub();
      await runThrowing(s, ceremonies.approve, new CeremonyRefusal("challenge-unknown"));
      expect(s.recorded.map((r) => r.cause)).toEqual(["challenge-unknown"]);

      const flipped = stub();
      await runThrowing(
        flipped,
        { ...ceremonies.approve, workRefusal: "options-internal-error" },
        new CeremonyRefusal("challenge-unknown"),
      );
      expect(flipped.recorded.map((r) => r.cause)).toEqual(["options-internal-error"]);
    });

    it("is recorded as options-internal-error for options", async () => {
      const s = stub();
      await runThrowing(s, options.approve, new CeremonyRefusal("challenge-unknown"));
      expect(s.recorded.map((r) => r.cause)).toEqual(["options-internal-error"]);

      const flipped = stub();
      await runThrowing(flipped, { ...options.approve, workRefusal: "own-reason" }, new CeremonyRefusal("x"));
      expect(flipped.recorded.map((r) => r.cause)).toEqual(["x"]);
    });
  });

  describe("any other error", () => {
    it("is recorded as internal-error for a ceremony, with the ceremony's log line", async () => {
      const s = stub();
      const error = new Error("boom");
      await runThrowing(s, ceremonies["step-up"], error);
      expect(s.recorded.map((r) => r.cause)).toEqual(["internal-error"]);
      expect(logged).toHaveBeenCalledWith("passkey step-up failed; refusing it", error);

      logged.mockClear();
      const flipped = stub();
      await runThrowing(flipped, { ...ceremonies["step-up"], otherError: "options-internal-error" }, error);
      expect(flipped.recorded.map((r) => r.cause)).toEqual(["options-internal-error"]);
      expect(logged).toHaveBeenCalledWith("passkey step-up options failed; refusing them", error);
    });

    it("is recorded as options-internal-error for options, with the options log line", async () => {
      const s = stub();
      const error = new Error("boom");
      await runThrowing(s, options["step-up"], error);
      expect(s.recorded.map((r) => r.cause)).toEqual(["options-internal-error"]);
      expect(logged).toHaveBeenCalledWith("passkey step-up options failed; refusing them", error);

      const flipped = stub();
      await runThrowing(flipped, { ...options["step-up"], otherError: "internal-error" }, error);
      expect(flipped.recorded.map((r) => r.cause)).toEqual(["internal-error"]);
    });

    it("includes a limiter that fails", async () => {
      for (const [row, cause] of [
        [ceremonies.login, "internal-error"],
        [options.login, "options-internal-error"],
      ] as const) {
        const s = stub();
        s.parts.limiter = () => ({
          hit: async () => {
            throw new Error("limiter down");
          },
        });
        const outcome = await runRow(s, row);
        expect(outcome.ok).toBe(false);
        expect(s.recorded.map((r) => r.cause)).toEqual([cause]);
      }
    });
  });
});
