import { missingSourceWarning } from "./app-tier/missing-source-warning.ts";
import type { Limit, RateLimits } from "./app-tier/rate-limit.ts";
import { sha256Hex } from "./encoding.ts";
import type { CeremonyFailure } from "./failures.ts";
import type { RecordId } from "./identity/secrets.ts";
import { PasskeyError } from "./passkey-error.ts";
import type { CeremonyOutcome, RequestContext } from "./passkeys.ts";
import { CeremonyRefusal, uniformRefusal, type Ceremony } from "./refusal.ts";

// The refusal policy: the throttles and checks each ceremony step passes
// before its work runs, and which refusals are recorded, one row per step.
// Every refused step ends in the uniform refusal (ADR 0007); a row decides
// only what is checked first and what the failure log is told. This file is
// loaded in Node through `passkey-cloudflare/testing`, so it imports no
// Workers module.

/** What one ceremony step passes before its work runs, and which of its refusals are recorded. */
export interface RefusalPolicyRow {
  /** The ceremony a refusal is recorded under, and that the log names. */
  readonly recordedUnder: Ceremony;
  /** The per-source rate limit: its bucket, keyed by the source hash, and its key in `RateLimits`. */
  readonly perSource: { readonly bucket: string; readonly limit: keyof RateLimits } | null;
  /** Whether the step counts against `ceremonyGlobal`, in the `ceremony:global` bucket. */
  readonly ceremonyGlobal: boolean;
  /** Whether the step counts against `recoverPerSource`. */
  readonly recoverPerSource: boolean;
  /** Whether the configured RP ID is checked against the stored one, before any throttle. */
  readonly checksRelyingParty: boolean;
  /**
   * A request with no source address: `record` hashes the empty source and
   * records `source-unknown` under it; `refuse` refuses before hashing and
   * records nothing.
   */
  readonly missingSource: "record" | "refuse";
  /**
   * A full rate-limit bucket: `record` records `rate-limited`; `refuse`
   * refuses unrecorded, since a flood hits these first and recording each
   * would add a write per flood request.
   */
  readonly throttleRefusal: "record" | "refuse";
  /** A `CeremonyRefusal` the step's work throws: recorded with its own reason, or as `options-internal-error`. */
  readonly workRefusal: "own-reason" | "options-internal-error";
  /** Any other error: the cause it is recorded as, which also picks its log line. */
  readonly otherError: "internal-error" | "options-internal-error";
}

const CEREMONY_ROW: Omit<RefusalPolicyRow, "recordedUnder"> = {
  perSource: { bucket: "ceremony", limit: "ceremonyPerSource" },
  ceremonyGlobal: false,
  recoverPerSource: false,
  checksRelyingParty: true,
  missingSource: "record",
  throttleRefusal: "record",
  workRefusal: "own-reason",
  otherError: "internal-error",
};

/** Options for a ceremony nobody is signed in for. */
const ANONYMOUS_OPTIONS: Omit<RefusalPolicyRow, "recordedUnder"> = {
  perSource: { bucket: "options", limit: "optionsPerSource" },
  ceremonyGlobal: false,
  recoverPerSource: false,
  checksRelyingParty: false,
  missingSource: "refuse",
  throttleRefusal: "refuse",
  workRefusal: "options-internal-error",
  otherError: "options-internal-error",
};

/** Options for a ceremony a session asks for, which the session gates instead of a throttle. */
const SESSION_OPTIONS: Omit<RefusalPolicyRow, "recordedUnder"> = { ...ANONYMOUS_OPTIONS, perSource: null };

export const REFUSAL_POLICY: {
  readonly ceremonies: Readonly<Record<Ceremony, RefusalPolicyRow>>;
  readonly options: Readonly<Record<Ceremony, RefusalPolicyRow>>;
  readonly nameCheck: RefusalPolicyRow;
} = {
  ceremonies: {
    register: { ...CEREMONY_ROW, recordedUnder: "register", ceremonyGlobal: true },
    login: { ...CEREMONY_ROW, recordedUnder: "login", ceremonyGlobal: true },
    recover: { ...CEREMONY_ROW, recordedUnder: "recover", ceremonyGlobal: true, recoverPerSource: true },
    rebind: { ...CEREMONY_ROW, recordedUnder: "rebind", ceremonyGlobal: true },
    "step-up": { ...CEREMONY_ROW, recordedUnder: "step-up" },
    approve: { ...CEREMONY_ROW, recordedUnder: "approve" },
    enrol: { ...CEREMONY_ROW, recordedUnder: "enrol" },
  },
  options: {
    register: { ...ANONYMOUS_OPTIONS, recordedUnder: "register" },
    login: { ...ANONYMOUS_OPTIONS, recordedUnder: "login" },
    recover: { ...ANONYMOUS_OPTIONS, recordedUnder: "recover" },
    rebind: { ...ANONYMOUS_OPTIONS, recordedUnder: "rebind" },
    "step-up": { ...SESSION_OPTIONS, recordedUnder: "step-up" },
    approve: { ...SESSION_OPTIONS, recordedUnder: "approve" },
    enrol: { ...SESSION_OPTIONS, recordedUnder: "enrol" },
  },
  nameCheck: {
    ...ANONYMOUS_OPTIONS,
    recordedUnder: "register",
    perSource: { bucket: "name-check", limit: "nameCheckPerSource" },
  },
};

/**
 * The hash a source address is stored and rate limited under; with no address,
 * the hash of an empty one.
 */
export function hashSourceIp(
  sourceIp: string | null,
  hash: (data: string) => Promise<string> = sha256Hex,
): Promise<string> {
  return hash(`source:${sourceIp ?? ""}`);
}

/** What a running step has learned: the record a refusal is recorded on, once known. */
export interface Trail {
  recordId?: RecordId;
}

/** What the runner checks and records with. `createPasskeys` passes the real ones; a test passes stubs. */
export interface RefusalRunnerParts {
  sha256Hex(data: string): Promise<string>;
  /** The rate-limit bucket of that name. */
  limiter(bucket: string): { hit(limit: Limit, now: number): Promise<boolean> };
  limits: RateLimits;
  /** Throws a `CeremonyRefusal` when the deployment's passkeys were made for another RP ID. */
  checkRelyingParty(ceremony: Ceremony): Promise<void>;
  /** Records a refusal, on the record once `trail` names one; never throws. */
  recordFailure(trail: Trail, failure: CeremonyFailure): Promise<void>;
  refusalFloorMs: number;
}

/** The step's own work, given the trail to name its record in and the source address's hash. */
export type StepWork<T> = (trail: Trail, sourceHash: string) => Promise<T>;

/**
 * The runner: passes a request through its row's checks in order (source
 * known, RP ID, per-source limit, global limit, recover limit), then runs the
 * step's work. Any refusal, and any unexpected error, becomes the one uniform
 * response, no sooner than the refusal floor, recorded as the row says. A
 * PasskeyError, which is meant to tell the person why, passes through.
 */
export function refusalRunner(parts: RefusalRunnerParts) {
  const refusal = (ctx: RequestContext) => uniformRefusal(ctx.startedAt, parts.refusalFloorMs);

  /**
   * Whether the request has a source address. When it has none, every
   * per-source limit would be shared by every caller, so the request is to be
   * refused; the first such request on each isolate logs why.
   */
  function sourceKnown(ctx: RequestContext, ceremony: Ceremony): boolean {
    if (ctx.sourceIp) return true;
    if (!missingSourceWarning.logged) {
      missingSourceWarning.logged = true;
      console.error(
        `passkey ${ceremony} refused: the request has no source address, so every ceremony and options request is refused; set sourceOf in the passkey config to read it`,
      );
    }
    return false;
  }

  /** Whether the request is within every limit its row names, counting a hit against each up to the first full one. */
  async function withinLimits(row: RefusalPolicyRow, sourceHash: string, now: number): Promise<boolean> {
    const buckets: [string, Limit][] = [];
    if (row.perSource) buckets.push([`${row.perSource.bucket}:${sourceHash}`, parts.limits[row.perSource.limit]]);
    if (row.ceremonyGlobal) buckets.push(["ceremony:global", parts.limits.ceremonyGlobal]);
    if (row.recoverPerSource) buckets.push([`recover:${sourceHash}`, parts.limits.recoverPerSource]);
    for (const [bucket, limit] of buckets) {
      if (!(await parts.limiter(bucket).hit(limit, now))) return false;
    }
    return true;
  }

  return async function run<T>(
    ctx: RequestContext,
    row: RefusalPolicyRow,
    work: StepWork<T>,
  ): Promise<CeremonyOutcome<T>> {
    const ceremony = row.recordedUnder;
    const known = sourceKnown(ctx, ceremony);
    if (!known && row.missingSource === "refuse") return { ok: false, response: await refusal(ctx) };
    // With no source address, the hash of an empty one, which the refusal is recorded under.
    const sourceHash = await hashSourceIp(ctx.sourceIp, parts.sha256Hex);
    const trail: Trail = {};
    let working = false;
    let cause: string;
    try {
      if (!known) throw new CeremonyRefusal("source-unknown");
      // First of the calls, so that a step refused for its RP ID writes nothing but its failure.
      if (row.checksRelyingParty) await parts.checkRelyingParty(ceremony);
      if (!(await withinLimits(row, sourceHash, ctx.now))) {
        if (row.throttleRefusal === "refuse") return { ok: false, response: await refusal(ctx) };
        throw new CeremonyRefusal("rate-limited");
      }
      working = true;
      return { ok: true, value: await work(trail, sourceHash) };
    } catch (error) {
      if (error instanceof PasskeyError) throw error;
      // The runner's own refusals (source, RP ID, throttle) always keep their reason.
      if (error instanceof CeremonyRefusal && (!working || row.workRefusal === "own-reason")) {
        cause = error.reason;
      } else {
        const failed = row.otherError === "internal-error" ? "failed; refusing it" : "options failed; refusing them";
        console.error(`passkey ${ceremony} ${failed}`, error);
        cause = error instanceof CeremonyRefusal ? row.workRefusal : row.otherError;
      }
    }
    await parts.recordFailure(trail, { ceremony, cause, at: ctx.now, sourceHash });
    return { ok: false, response: await refusal(ctx) };
  };
}
