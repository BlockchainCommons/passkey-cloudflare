import { unavailableState, type RecordSummary } from "../identity/record.ts";
import { isRecordId, type RecordId } from "../identity/secrets.ts";
import { PasskeyError, type Passkeys, type RequestContext } from "../passkeys.ts";
import { operatorInternals, type RebindLinkRefusal } from "./operator-access.ts";
import {
  operatorLog,
  type BuiltInOperatorAction,
  type OperatorActionName,
  type OperatorLogBy,
  type OperatorLogEntry,
  type OperatorTargetKind,
} from "./operator-log.ts";

// Every operator action runs one pipeline: the caller's session, the operator
// role, a fresh step-up, the target, the action's check, the log entry, then
// the action. The entry is written before the action, so nothing is done
// without one; if it cannot be written, the action does not run. Who holds the
// operator role is the application's decision (ADR 0003): it passes its
// `OperatorRoles` in, and the library runs the rest. An application names its
// prefix once, and its own actions and target kinds carry it, so no entry it
// writes can pass for one of the library's actions or another app's.
//
// One action runs without an operator: an application may issue a rebind link
// under a name it declared at setup (ADR 0016). It has no session, role or
// step-up to check; from the target on, it takes the pipeline's own steps.

/** Whether a record holds the operator role, or `unknown` when the application cannot tell. */
export type RecordRole = "operator" | "not-operator" | "unknown";

/**
 * Who holds the operator role. The application decides; the library only asks,
 * and it asks two questions, because "no" stops a caller but lets an action on
 * a record go ahead.
 */
export interface OperatorRoles {
  /** Whether the signed-in caller, whose record this is, holds the operator role. */
  callerIsOperator(recordId: RecordId): Promise<boolean>;
  /**
   * Whether the record an action is about to act on holds the operator role,
   * whoever is asking, and when nobody is signed in (`issueRebindLink`). An
   * application that knows only its caller's role answers `unknown`, never
   * `not-operator`: some actions take a record over or remove it, and refuse
   * one that is, or may be, an operator's.
   */
  recordRole(recordId: RecordId): Promise<RecordRole>;
}

/** Why the pipeline refused an action before its entry was written. */
export type OperatorRefusal = "not-logged-in" | "not-operator" | "step-up-required" | "not-found";

/** Why an action that refuses an operator's record did: it is one, or the application cannot tell. */
export type OperatorRecordRefusal = "operator-record" | "operator-unknown";

/** An operator action's outcome: its result, or a named refusal (the pipeline's, or the action's own). */
export type OperatorOutcome<Result, Refusal extends string = never> =
  | { ok: true; value: Result }
  | { ok: false; refusal: OperatorRefusal | Refusal };

/**
 * A name in an application's own namespace: its prefix, a colon, then the name
 * (`forge:delete-project`). The name follows the prefix's pattern, checked when
 * each action runs: a lowercase letter, then lowercase letters, digits or hyphens.
 */
export type AppName<Prefix extends string> = `${Prefix}:${string}`;

/** What an action found to act on: the target it logs, and the member it concerns where there is one. */
export interface Targeted<Kind extends OperatorTargetKind = OperatorTargetKind> {
  target: { kind: Kind; id: string };
  recordId?: RecordId;
}

/** An action's own refusal, returned from `act` after its entry is written: the entry then stands for an undone action. */
export class OperatorActionRefused<Refusal extends string> {
  constructor(readonly refusal: Refusal) {}
}

/** Refuse an action from inside `act`. */
export function refuseAction<Refusal extends string>(refusal: Refusal): OperatorActionRefused<Refusal> {
  return new OperatorActionRefused(refusal);
}

/** An operator action the pipeline logs, with the names it may log under. */
interface PipelineAction<
  Result,
  Refusal extends string,
  Action extends OperatorActionName,
  Kind extends OperatorTargetKind,
> {
  /** The action's name, as its log entry records it. */
  action: Action;
  /** What the action acts on, or null for `not-found`. */
  target(): Promise<Targeted<Kind> | null>;
  /** A refusal for this target, checked before anything is logged; null to go ahead. */
  check?(found: Targeted<Kind>): Promise<Refusal | null>;
  /** The work, done once the entry is written, and its result. */
  act(found: Targeted<Kind>, operatorId: RecordId): Promise<Result | OperatorActionRefused<Refusal>>;
}

/**
 * An application's own operator action, which is logged. Its name carries the
 * application's prefix and a colon (`forge:delete-project`), and so does its
 * target's kind (`forge:project`), unless the target is a member's record
 * (`record`). The library's own actions keep plain names, which an
 * application's action cannot take.
 *
 * An action that reaches many Durable Objects (a list, a bulk change) grows
 * with the deployment: Workers Free allows 1,000 calls to Cloudflare services
 * per request, and each idle object adds a cold first touch. Prefer an answer
 * one object can give, or cap how many objects one request reaches and say in
 * the answer when it was cut short.
 */
export type LoggedOperatorAction<
  Result,
  Refusal extends string = never,
  Prefix extends string = string,
> = PipelineAction<Result, Refusal, AppName<Prefix>, "record" | AppName<Prefix>>;

/**
 * Which built-in actions refuse an operator's record. A rebind link hands the
 * role to whoever uses it, and a removal cannot be undone, so an operator is
 * taken off the role first. Suspend goes ahead: it is how a deployment stops an
 * operator whose passkey was stolen.
 */
const OPERATOR_RECORDS = {
  lookup: "allowed",
  "create-rebind-link": "refused",
  suspend: "allowed",
  resume: "allowed",
  remove: "refused",
  "allow-name": "allowed",
} as const satisfies Record<BuiltInOperatorAction, "allowed" | "refused">;

/** The refusals an action's target can meet under `OPERATOR_RECORDS`. */
type TargetRefusal<Action extends BuiltInOperatorAction> = (typeof OPERATOR_RECORDS)[Action] extends "refused"
  ? OperatorRecordRefusal
  : never;

/** A library action: a plain name, on a member's record. */
type BuiltInAction<Result, Refusal extends string, Action extends BuiltInOperatorAction> = PipelineAction<
  Result,
  Refusal,
  Action,
  "record"
>;

/**
 * An operator read that writes no log entry. It still needs the operator role
 * and a fresh step-up. Only two kinds may skip the entry, and each says which
 * it is where a reviewer sees it:
 *
 * - `tier-0`: data already shown to others, such as member names (ADR 0010).
 *   A member's state and counts are seen one member at a time, each view
 *   logged; a view of that data for many members or items at once is not a
 *   tier-0 read.
 * - `operator-log`: reading the operator log, the operators' own record.
 *   Logging each view would add an entry every time it was opened.
 */
export interface UnloggedOperatorRead<Result> {
  unlogged: "tier-0" | "operator-log";
  read(operatorId: RecordId): Promise<Result>;
}

/** What an operator sees of a member: the record's state and counts, and the operator log entries that concern it. */
export interface MemberView {
  recordId: RecordId;
  summary: RecordSummary;
  entries: OperatorLogEntry[];
  /** Whether the name the operator gave was retired with its member, where the answer says. */
  retired?: boolean;
}

/** A built-in action's result: the member as it now stands. */
export interface MemberActed {
  member: MemberView;
}

/** One member in the list of every member name. */
export interface ListedMember {
  memberName: string;
  recordId: RecordId;
  retired: boolean;
}

/** What an application allows one of its declared names, when it issues a rebind link with no operator. */
export interface RebindIssuer {
  /**
   * Whether links may be issued under this name for a member who holds the
   * operator role. Such a link hands over that role, and with it every member,
   * so they are refused by default. When true, the roles are not asked whether
   * the member holds it.
   */
  operatorRecords?: boolean;
}

/** A rebind link issued with no operator: the link value, or why none was made. */
export type IssuedRebindLink =
  | { ok: true; value: string }
  | { ok: false; refusal: "not-found" | OperatorRecordRefusal | RebindLinkRefusal };

export interface OperatorsConfig<Prefix extends string = string> {
  /**
   * The passkeys `createPasskeys` built. The operator actions and the operator
   * log are reached through them, under the bindings and storage prefix they
   * were built with; the `Passkeys` interface itself carries no operator action.
   */
  passkeys: Passkeys;
  /** Who holds the operator role: whether this request's caller does, and whether any given record does. */
  roles: OperatorRoles;
  /**
   * The prefix the application's own action names and target kinds carry: a
   * lowercase letter, then lowercase letters, digits or hyphens (`forge`).
   * Give it as a literal, so the types hold an action to it; a prefix typed as
   * `string` is still checked when each action runs, before its entry.
   */
  appPrefix: Prefix;
  /**
   * The names the application may issue a rebind link under with no operator
   * signed in (`issueRebindLink`), each with its prefix (`acme:billing-support`)
   * and following the same pattern as its action names. Declare none, the
   * default, and it can issue none.
   *
   * Give each way of verifying a person its own name, since the name is all the
   * operator log says of who issued the link. The log keeps it for good, and
   * members will be able to read it in the entries on their own record, so
   * choose names you are content for them to see, with nobody's personal data.
   */
  rebindIssuers?: Readonly<Record<AppName<Prefix>, RebindIssuer>>;
}

const LOWERCASE_NAME = /^[a-z][a-z0-9-]*$/;

/**
 * The operator pipeline, and the library's operator actions on it. Each
 * operation takes the request's session value and context, and returns an
 * outcome; the application turns it into its answer. It adds no routing, no
 * Origin check and no status codes.
 */
export function createOperators<const Prefix extends string>({
  passkeys,
  roles,
  appPrefix,
  rebindIssuers,
}: OperatorsConfig<Prefix>) {
  if (!LOWERCASE_NAME.test(appPrefix)) {
    throw new TypeError(
      `An app prefix is a lowercase letter, then lowercase letters, digits or hyphens: ${JSON.stringify(appPrefix)}`,
    );
  }
  const internals = operatorInternals(passkeys);
  const log = operatorLog(internals.operatorLog, internals.storagePrefix);

  /** Whether a name is in the application's own namespace, with a name after its prefix in the prefix's own pattern. */
  function isAppName(name: string): name is AppName<Prefix> {
    return name.startsWith(`${appPrefix}:`) && LOWERCASE_NAME.test(name.slice(appPrefix.length + 1));
  }

  /** Refuse a name the types should have kept out, such as one cast past them, before any entry carries it. */
  function notAppName(what: string, name: string): TypeError {
    return new TypeError(
      `An app's ${what} carries its prefix "${appPrefix}:" and a name: a lowercase letter, ` +
        `then lowercase letters, digits or hyphens: ${JSON.stringify(name)}`,
    );
  }

  // Copied once, so what was declared at setup stands whatever becomes of the object it came in.
  const issuers = new Map<string, { name: AppName<Prefix>; operatorRecords: boolean }>();
  for (const [name, allowed] of Object.entries<RebindIssuer>(rebindIssuers ?? {})) {
    if (!isAppName(name)) throw notAppName("rebind issuer", name);
    issuers.set(name, { name, operatorRecords: allowed.operatorRecords === true });
  }

  /** The caller's record id, if they hold the operator role and have stepped up; otherwise the refusal. */
  async function steppedUpOperator(
    sessionValue: string | null | undefined,
    ctx: RequestContext,
  ): Promise<{ ok: true; operatorId: RecordId } | { ok: false; refusal: OperatorRefusal }> {
    const principal = await passkeys.authenticate(sessionValue);
    if (!principal) return { ok: false, refusal: "not-logged-in" };
    if (!(await roles.callerIsOperator(principal.recordId))) return { ok: false, refusal: "not-operator" };
    try {
      await passkeys.requireStepUp(ctx, sessionValue);
    } catch (e) {
      if (e instanceof PasskeyError && e.code === "step-up-required") return { ok: false, refusal: "step-up-required" };
      if (e instanceof PasskeyError && e.code === "not-logged-in") return { ok: false, refusal: "not-logged-in" };
      throw e;
    }
    return { ok: true, operatorId: principal.recordId };
  }

  /** Run one operator action or declared unlogged read through the pipeline. Each refusal stops it before the entry. */
  async function pipeline<Result, Refusal extends string>(
    sessionValue: string | null | undefined,
    ctx: RequestContext,
    definition: PipelineAction<Result, Refusal, OperatorActionName, OperatorTargetKind> | UnloggedOperatorRead<Result>,
    checkNames?: (action: string, kind: string) => void,
  ): Promise<OperatorOutcome<Result, Refusal>> {
    const operator = await steppedUpOperator(sessionValue, ctx);
    if (!operator.ok) return operator;
    const { operatorId } = operator;
    if ("unlogged" in definition) return { ok: true, value: await definition.read(operatorId) };
    const by = { kind: "operator", recordId: operatorId } as const;
    return logged(ctx, by, definition, (found) => definition.act(found, operatorId), checkNames);
  }

  /**
   * Find an action's target, check it, write the entry, then act: the steps
   * every logged action takes, whoever asked for it.
   */
  async function logged<Result, Refusal extends string>(
    ctx: RequestContext,
    by: OperatorLogBy,
    definition: Omit<PipelineAction<Result, Refusal, OperatorActionName, OperatorTargetKind>, "act">,
    act: (found: Targeted) => Promise<Result | OperatorActionRefused<Refusal>>,
    checkNames?: (action: string, kind: string) => void,
  ): Promise<{ ok: true; value: Result } | { ok: false; refusal: "not-found" | Refusal }> {
    const found = await definition.target();
    if (!found) return { ok: false, refusal: "not-found" };
    const refusal = await definition.check?.(found);
    if (refusal) return { ok: false, refusal };
    // Read the names once, check them, and log what was checked.
    const action = definition.action;
    const target = { kind: found.target.kind, id: found.target.id };
    checkNames?.(action, target.kind);
    await log().append({
      by,
      action,
      target,
      ...(found.recordId ? { recordId: found.recordId } : {}),
      at: ctx.now,
    });
    const result = await act(found);
    if (result instanceof OperatorActionRefused) return { ok: false, refusal: result.refusal };
    return { ok: true, value: result };
  }

  function run<Result, Refusal extends string = never>(
    sessionValue: string | null | undefined,
    ctx: RequestContext,
    definition: LoggedOperatorAction<Result, Refusal, Prefix>,
  ): Promise<OperatorOutcome<Result, Refusal>>;
  function run<Result>(
    sessionValue: string | null | undefined,
    ctx: RequestContext,
    definition: UnloggedOperatorRead<Result>,
  ): Promise<OperatorOutcome<Result>>;
  /** Run one of the application's own operator actions, or a declared unlogged read, through the pipeline. */
  async function run<Result, Refusal extends string>(
    sessionValue: string | null | undefined,
    ctx: RequestContext,
    definition: LoggedOperatorAction<Result, Refusal, Prefix> | UnloggedOperatorRead<Result>,
  ): Promise<OperatorOutcome<Result, Refusal>> {
    if ("unlogged" in definition) return pipeline(sessionValue, ctx, definition);
    return pipeline(sessionValue, ctx, definition, (action, kind) => {
      if (!isAppName(action)) throw notAppName("operator action", action);
      if (kind !== "record" && !isAppName(kind)) throw notAppName("operator target kind", kind);
    });
  }

  /**
   * The target rule: an action that refuses an operator's record goes ahead
   * only when the application says plainly that the record is not one.
   */
  async function targetRefusal<Action extends BuiltInOperatorAction>(
    action: Action,
    recordId: RecordId,
  ): Promise<TargetRefusal<Action> | null> {
    if (OPERATOR_RECORDS[action] === "allowed") return null;
    const role = await roles.recordRole(recordId);
    if (role === "not-operator") return null;
    const refusal: OperatorRecordRefusal = role === "operator" ? "operator-record" : "operator-unknown";
    return refusal as TargetRefusal<Action>;
  }

  /** Why no rebind link is made for a member as they now stand, or null to go ahead. */
  async function rebindLinkRefusal(recordId: RecordId): Promise<RebindLinkRefusal | null> {
    return unavailableState(await internals.recordSummary(recordId));
  }

  /**
   * Make a rebind link once its entry is written. The member can be suspended
   * or removed between the check and here; the record then refuses, and the
   * entry stands for an undone action.
   */
  async function makeRebindLink(
    ctx: RequestContext,
    recordId: RecordId,
  ): Promise<string | OperatorActionRefused<RebindLinkRefusal>> {
    const made = await internals.createRebindLink(ctx, recordId);
    return made.ok ? made.link : refuseAction(made.refusal);
  }

  /** Run one of the library's own actions through the pipeline, its target held to the target rule first. */
  function builtIn<Result, Action extends BuiltInOperatorAction, Refusal extends string = never>(
    sessionValue: string | null | undefined,
    ctx: RequestContext,
    definition: BuiltInAction<Result, Refusal, Action>,
  ): Promise<OperatorOutcome<Result, Refusal | TargetRefusal<Action>>> {
    return pipeline<Result, Refusal | TargetRefusal<Action>>(sessionValue, ctx, {
      ...definition,
      async check(found: Targeted<"record">) {
        return (await targetRefusal(definition.action, member(found))) ?? (await definition.check?.(found)) ?? null;
      },
    });
  }

  /** What an operator sees of a member. */
  async function memberView(recordId: RecordId): Promise<MemberView> {
    return { recordId, summary: await internals.recordSummary(recordId), entries: await log().listFor(recordId) };
  }

  /** A record as an action's target. */
  function theRecord(recordId: RecordId): Targeted<"record"> {
    return { target: { kind: "record", id: recordId }, recordId };
  }

  /** The record named by `recordId`, if it is one that exists. */
  async function recordById(recordId: unknown): Promise<Targeted<"record"> | null> {
    if (!isRecordId(recordId)) return null;
    try {
      await internals.recordSummary(recordId);
      return theRecord(recordId);
    } catch (e) {
      if (e instanceof PasskeyError && e.code === "not-found") return null;
      throw e;
    }
  }

  /** The record holding a member name, retired or not. */
  async function recordByMemberName(memberName: string): Promise<Targeted<"record"> | null> {
    const recordId = await passkeys.resolveMemberName(memberName);
    return recordId ? theRecord(recordId) : null;
  }

  /** The member a record target concerns; every built-in action's target has one. */
  function member(found: Targeted): RecordId {
    return found.recordId!;
  }

  return {
    run,

    /** A member's state, counts and log entries, found by member name, and whether the name is retired. */
    lookup(sessionValue: string | null | undefined, ctx: RequestContext, memberName: string) {
      return builtIn(sessionValue, ctx, {
        action: "lookup",
        target: () => recordByMemberName(memberName),
        act: async (found): Promise<MemberView> => ({
          ...(await memberView(member(found))),
          retired: await passkeys.isRetiredMemberName(memberName),
        }),
      });
    },

    /**
     * A rebind link value for a record, and the member as it now stands.
     * Refused for anyone who holds the operator role, the caller included
     * (`operator-record`), or who may (`operator-unknown`): whoever used the
     * link would hold it too. Refused for a member who is `suspended`, who must
     * be resumed first, or `removed`, for whom no link could ever work.
     */
    createRebindLink(sessionValue: string | null | undefined, ctx: RequestContext, recordId: unknown) {
      return builtIn(sessionValue, ctx, {
        action: "create-rebind-link",
        target: () => recordById(recordId),
        check: (found) => rebindLinkRefusal(member(found)),
        act: async (found) => {
          const link = await makeRebindLink(ctx, member(found));
          if (link instanceof OperatorActionRefused) return link;
          return { link, member: await memberView(member(found)) } satisfies MemberActed & { link: string };
        },
      });
    },

    /**
     * A rebind link value for a record, issued by the application with no
     * operator signed in, under a name it declared in `rebindIssuers`. A name
     * it did not declare throws a `TypeError`. Unless the name is allowed
     * operator records, a member who holds the operator role is refused
     * (`operator-record`), and so is one who may (`operator-unknown`). Under any
     * name, a `suspended` or `removed` member is refused, as from an operator.
     *
     * Whoever uses the link is signed in as that member, and the library cannot
     * see how the application verified the person: check them first, and guard
     * the route that calls this. With a link it returns nothing else of
     * the member; their counts are an operator's logged lookup. A refusal does
     * say that they are suspended or removed, and writes no entry.
     */
    async issueRebindLink(ctx: RequestContext, issuer: AppName<Prefix>, recordId: unknown): Promise<IssuedRebindLink> {
      const declared = issuers.get(issuer);
      if (!declared) {
        throw new TypeError(`An app issues a rebind link under a name it declares: ${JSON.stringify(issuer)}`);
      }
      return logged<string, OperatorRecordRefusal | RebindLinkRefusal>(
        ctx,
        { kind: "app", name: declared.name },
        {
          action: "create-rebind-link",
          target: () => recordById(recordId),
          check: async (found) =>
            (declared.operatorRecords ? null : await targetRefusal("create-rebind-link", member(found))) ??
            (await rebindLinkRefusal(member(found))),
        },
        (found) => makeRebindLink(ctx, member(found)),
      );
    },

    suspend(sessionValue: string | null | undefined, ctx: RequestContext, recordId: unknown) {
      return builtIn(sessionValue, ctx, {
        action: "suspend",
        target: () => recordById(recordId),
        act: async (found): Promise<MemberActed> => {
          await internals.suspend(ctx, member(found));
          return { member: await memberView(member(found)) };
        },
      });
    },

    resume(sessionValue: string | null | undefined, ctx: RequestContext, recordId: unknown) {
      return builtIn(sessionValue, ctx, {
        action: "resume",
        target: () => recordById(recordId),
        act: async (found): Promise<MemberActed> => {
          await internals.resume(member(found));
          return { member: await memberView(member(found)) };
        },
      });
    },

    /**
     * Remove a member. Refused for anyone who holds the operator role
     * (`operator-record`) or who may (`operator-unknown`).
     */
    remove(sessionValue: string | null | undefined, ctx: RequestContext, recordId: unknown) {
      return builtIn(sessionValue, ctx, {
        action: "remove",
        target: () => recordById(recordId),
        act: async (found): Promise<MemberActed> => {
          await internals.remove(ctx, member(found));
          // Removal retires the name the record holds, unless it was allowed again before.
          const memberName = await passkeys.memberName(member(found));
          const retired = memberName !== null && (await passkeys.isRetiredMemberName(memberName));
          return { member: { ...(await memberView(member(found))), retired } };
        },
      });
    },

    /** Let a retired member name be registered again, refused (`name-not-retired`) for a name that is not retired. */
    allowName(sessionValue: string | null | undefined, ctx: RequestContext, memberName: string) {
      return builtIn(sessionValue, ctx, {
        action: "allow-name",
        target: () => recordByMemberName(memberName),
        check: async () => ((await passkeys.isRetiredMemberName(memberName)) ? null : "name-not-retired"),
        act: async (found) => {
          // The name can stop being retired between the check and here; the entry then stands for an undone action.
          if (!(await internals.allowRetiredMemberName(memberName))) return refuseAction("name-not-retired");
          return { member: { ...(await memberView(member(found))), retired: false } } satisfies MemberActed;
        },
      });
    },

    /**
     * Every member name, from one registry read: each name with its record and
     * whether it is retired. Names are shown to others, so this is a tier-0
     * read and reads no record; a member's state and counts come only from a
     * lookup, logged against their record.
     */
    memberNames(sessionValue: string | null | undefined, ctx: RequestContext) {
      return run(sessionValue, ctx, {
        unlogged: "tier-0",
        read: (): Promise<ListedMember[]> => internals.memberNames(),
      });
    },

    /** The operator log's recent entries. */
    logEntries(sessionValue: string | null | undefined, ctx: RequestContext) {
      return run(sessionValue, ctx, {
        unlogged: "operator-log",
        read: async (): Promise<OperatorLogEntry[]> => log().list(),
      });
    },
  };
}

export type Operators = ReturnType<typeof createOperators>;
