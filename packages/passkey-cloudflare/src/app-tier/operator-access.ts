import type { RecordSummary, UnavailableState } from "../identity/record.ts";
import type { RecordId } from "../identity/secrets.ts";
import type { RequestContext } from "../passkeys.ts";
import type { OperatorLog } from "./operator-log.ts";
import type { ListedMember } from "./operators.ts";

// The operator actions, kept off the `Passkeys` an application holds, so the
// library offers them only through `createOperators` and nothing it offers is
// done without a log entry (ADR 0011). `createPasskeys` puts its internals here
// when it builds its object, and `createOperators` reads them.
// This file is in none of the package's `exports` entries, so an application
// cannot import it. A hidden symbol property would not do: any code can list
// an object's symbols.

/** Why no rebind link is made for a member: they are suspended, or removed for good. */
export type RebindLinkRefusal = UnavailableState;

/** A rebind link value the record stored, or why it would not. */
export type MadeRebindLink = { ok: true; link: string } | { ok: false; refusal: RebindLinkRefusal };

/** What the operator pipeline needs from a `Passkeys` that no application code can reach. */
export interface OperatorInternals {
  /** The prefix on every Durable Object instance name these passkeys address, so stores beside them use the same. */
  storagePrefix: string | undefined;
  /** The `OPERATOR_LOG` binding these passkeys were built with. */
  operatorLog: DurableObjectNamespace<OperatorLog>;

  /**
   * Every member name that resolves to a record, retired names included, in
   * name order, with the record and whether the name is retired. It reads the
   * whole name registry in one call, with no paging, so its answer grows with
   * the deployment. A name claimed by a registration that has not completed is
   * listed too; `recordSummary` of its record answers `not-found`.
   */
  memberNames(): Promise<ListedMember[]>;
  /**
   * Let anyone register a retired member name again, on a new record; the
   * removed record stays removed. Answers the removed record, or null when
   * the name is not retired.
   */
  allowRetiredMemberName(memberName: string): Promise<RecordId | null>;
  /** Create a single-use, expiring rebind link value for a record, unless it is suspended or removed. */
  createRebindLink(ctx: RequestContext, recordId: RecordId): Promise<MadeRebindLink>;
  /**
   * A record's state and counts, read without the member's session.
   *
   * It returns counts and state only, to keep small what an operator sees day
   * to day. The device detail (passkey providers, last use, session browsers)
   * still exists in storage, so this is no privacy guarantee against an
   * operator, who runs the deployment and can read its storage directly. A
   * member's privacy from an operator rests on trusting the operator, not on
   * the software.
   */
  recordSummary(recordId: RecordId): Promise<RecordSummary>;
  /** Suspend a principal: its sessions and rebind links end now and its logins are refused. */
  suspend(ctx: RequestContext, recordId: RecordId): Promise<void>;
  /**
   * Remove a principal, for good: its sessions end now, every ceremony is
   * refused, and its member name is retired. Removing it again retires a
   * name that a failed earlier removal left unretired.
   */
  remove(ctx: RequestContext, recordId: RecordId): Promise<void>;
  /** Lift a suspension, which brings back no rebind link. A removed principal stays removed. */
  resume(recordId: RecordId): Promise<void>;
}

const internals = new WeakMap<object, OperatorInternals>();

/** Keep `passkeys`' operator internals where only the operator pipeline reads them. */
export function keepOperatorInternals(passkeys: object, operatorInternals: OperatorInternals): void {
  internals.set(passkeys, operatorInternals);
}

/** The operator internals of passkeys `createPasskeys` built; a `TypeError` for any other object. */
export function operatorInternals(passkeys: object): OperatorInternals {
  const found = internals.get(passkeys);
  if (!found) throw new TypeError("createOperators: `passkeys` must come from createPasskeys");
  return found;
}
