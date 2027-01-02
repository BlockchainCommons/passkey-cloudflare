import { env } from "cloudflare:test";
import {
  createOperators,
  createPasskeys,
  type LoggedOperatorAction,
  type OperatorLogEntry,
  type OperatorRoles,
  type Passkeys,
  type RecordId,
  type RecordRole,
} from "passkey-cloudflare";
import { identityRecords, operatorLog } from "passkey-cloudflare/testing/stores";
import { describe, expect, it } from "vitest";
import { overriding, rejecting } from "./failing-namespaces.ts";
import { ORIGIN, testApp, uniqueName, type Browser } from "./harness.ts";

// The library's operator pipeline as an application uses it for an action of
// its own, apart from the demo's routes: an app-prefixed action and target
// kind, run through `createOperators` on the test app's storage.

/** An app with one stepped-up operator, one operator who has not stepped up, and one ordinary person. */
async function deployment() {
  let now = Date.now();
  const app = testApp({ clock: () => now });
  const operator = app.browser();
  const { recordId: operatorId } = await operator.register(uniqueName("operator"));
  const unsteppedOperator = app.browser();
  const { recordId: unsteppedId } = await unsteppedOperator.register(uniqueName("operator"));
  const person = app.browser();
  const personName = uniqueName("person");
  const personId = (await person.register(personName)).recordId as RecordId;
  // A registration counts as a fresh step-up; let every one go stale, then step up the operator alone.
  now += 11 * 60 * 1000;
  await operator.stepUp();
  /** The library on this app's storage, as the app builds it, on `bindings`. */
  const passkeysOn = (bindings: typeof env) =>
    createPasskeys(bindings, {
      rp: { id: env.RP_ID, name: env.RP_NAME, origin: env.ORIGIN },
      refusalFloorMs: 0,
      storagePrefix: app.storagePrefix,
      clock: () => now,
    });
  const passkeys = passkeysOn(env);
  const log = operatorLog(env.OPERATOR_LOG, app.storagePrefix);
  const isListed = (recordId: RecordId) => recordId === operatorId || recordId === unsteppedId;
  const roles: OperatorRoles = {
    callerIsOperator: async (recordId) => isListed(recordId),
    recordRole: async (recordId) => (isListed(recordId) ? "operator" : "not-operator"),
  };
  const operators = createOperators({ passkeys, roles, appPrefix: "forge" });
  /** The request context for one browser's request, as the app would build it. */
  const ctx = (browser: Browser) =>
    passkeys.context(
      new Request(ORIGIN, { headers: { "CF-Connecting-IP": browser.ip, "User-Agent": browser.userAgent } }),
    );
  /** A record's state and counts. Reading them writes no entry. */
  const summary = async (recordId: RecordId) =>
    (await identityRecords(env.IDENTITY_RECORDS, app.storagePrefix)(recordId).summary(now))!;
  /** Whether a member has a rebind link outstanding. */
  const linkOutstanding = async (recordId: RecordId) => (await summary(recordId)).rebindLinkOutstanding;
  /** The operator, as a log entry names who acted. */
  const by = { kind: "operator", recordId: operatorId as RecordId } as const;
  return {
    app,
    operator,
    operatorId: operatorId as RecordId,
    by,
    unsteppedOperator,
    unsteppedId: unsteppedId as RecordId,
    person,
    personName,
    personId,
    passkeys,
    passkeysOn,
    roles,
    operators,
    log,
    ctx,
    summary,
    linkOutstanding,
  };
}

describe("an app's own operator action", () => {
  it("writes one entry with its action, target and member before its work runs", async () => {
    const { operator, by, personId, operators, log, ctx } = await deployment();
    let seenByWork: OperatorLogEntry[] | null = null;

    const outcome = await operators.run(operator.session, ctx(operator), {
      action: "forge:delete-project",
      target: async () => ({ target: { kind: "forge:project", id: "project-1" }, recordId: personId }),
      act: async () => {
        seenByWork = await log().list();
        return "deleted";
      },
    });

    const entry = {
      by,
      action: "forge:delete-project",
      target: { kind: "forge:project", id: "project-1" },
      recordId: personId,
      at: expect.any(Number),
    };
    expect(outcome).toEqual({ ok: true, value: "deleted" });
    expect(seenByWork).toEqual([entry]);
    expect(await log().list()).toEqual([entry]);
  });

  it("writes no entry and runs no work when any step refuses", async () => {
    const { operator, unsteppedOperator, person, personId, operators, log, ctx } = await deployment();
    let worked = 0;
    type Action = LoggedOperatorAction<string, "forge:project-locked", "forge">;
    const action = (overrides: Partial<Action> = {}): Action => ({
      action: "forge:delete-project",
      target: async () => ({ target: { kind: "forge:project", id: "project-1" }, recordId: personId }),
      act: async () => {
        worked++;
        return "deleted";
      },
      ...overrides,
    });

    const refusals = [
      await operators.run(undefined, ctx(operator), action()),
      await operators.run(person.session, ctx(person), action()),
      await operators.run(unsteppedOperator.session, ctx(unsteppedOperator), action()),
      await operators.run(operator.session, ctx(operator), action({ target: async () => null })),
      await operators.run(operator.session, ctx(operator), action({ check: async () => "forge:project-locked" })),
    ].map((outcome) => (outcome.ok ? "ok" : outcome.refusal));

    expect(refusals).toEqual([
      "not-logged-in",
      "not-operator",
      "step-up-required",
      "not-found",
      "forge:project-locked",
    ]);
    expect(worked).toBe(0);
    expect(await log().list()).toEqual([]);
  });

  it("writes its entry to the operator log under its passkeys' storage prefix, and to no other", async () => {
    const { operator, personId, operators, log, ctx } = await deployment();

    const outcome = await operators.run(operator.session, ctx(operator), {
      action: "forge:delete-project",
      target: async () => ({ target: { kind: "forge:project", id: "project-1" }, recordId: personId }),
      act: async () => "deleted",
    });

    expect(outcome).toEqual({ ok: true, value: "deleted" });
    expect((await log().list()).map((entry) => entry.action)).toEqual(["forge:delete-project"]);
    expect(await operatorLog(env.OPERATOR_LOG)().list()).not.toContainEqual(
      expect.objectContaining({ recordId: personId }),
    );
  });

  it("does not run its work when its entry cannot be written", async () => {
    const { operator, personId, passkeysOn, roles, log, ctx } = await deployment();
    const passkeys = passkeysOn({ ...env, OPERATOR_LOG: rejecting(env.OPERATOR_LOG, "append") });
    const operators = createOperators({ passkeys, roles, appPrefix: "forge" });
    let worked = 0;

    const outcome = operators.run(operator.session, ctx(operator), {
      action: "forge:delete-project",
      target: async () => ({ target: { kind: "forge:project", id: "project-1" }, recordId: personId }),
      act: async () => {
        worked++;
        return "deleted";
      },
    });

    await expect(outcome).rejects.toThrow(/append failed/);
    expect(worked).toBe(0);
    expect(await log().list()).toEqual([]);
  });

  it("shows in its member's history when it names one, and only in the full log when it does not", async () => {
    const { operator, by, personName, personId, operators, log, ctx } = await deployment();
    const deleteProject = (id: string, recordId?: RecordId) =>
      operators.run(operator.session, ctx(operator), {
        action: "forge:delete-project",
        target: async () => ({ target: { kind: "forge:project", id }, ...(recordId ? { recordId } : {}) }),
        act: async () => "deleted",
      });
    await deleteProject("owned", personId);
    await deleteProject("ownerless");

    const looked = await operators.lookup(operator.session, ctx(operator), personName);

    const owned = { by, action: "forge:delete-project", target: { kind: "forge:project", id: "owned" } };
    const ownerless = {
      by,
      action: "forge:delete-project",
      target: { kind: "forge:project", id: "ownerless" },
    };
    const lookup = { by, action: "lookup", target: { kind: "record", id: personId }, recordId: personId };
    expect(looked.ok && looked.value.entries).toEqual([
      { ...owned, recordId: personId, at: expect.any(Number) },
      { ...lookup, at: expect.any(Number) },
    ]);
    expect(await log().list()).toEqual([
      { ...owned, recordId: personId, at: expect.any(Number) },
      { ...ownerless, at: expect.any(Number) },
      { ...lookup, at: expect.any(Number) },
    ]);
  });

  it("takes only prefixed names in an action defined for no app's prefix in particular", () => {
    const unprefixedAction: LoggedOperatorAction<string> = {
      // @ts-expect-error An app's action carries its prefix and a colon.
      action: "delete-project",
      target: async () => ({ target: { kind: "forge:project", id: "project-1" } }),
      act: async () => "deleted",
    };
    const unprefixedKind: LoggedOperatorAction<string> = {
      action: "forge:delete-project",
      // @ts-expect-error An app's target kind carries its prefix and a colon.
      target: async () => ({ target: { kind: "project", id: "project-1" } }),
      act: async () => "deleted",
    };
    expect([unprefixedAction, unprefixedKind]).toHaveLength(2);
  });

  it("takes only its own prefix, and the library's record kind, once the app has named its prefix", async () => {
    const { operator, personId, operators, ctx } = await deployment();
    const [session, context] = [operator.session, ctx(operator)];
    const project = async () => ({ target: { kind: "forge:project" as const, id: "project-1" } });
    const act = async () => "deleted";

    // @ts-expect-error A library action's name is not the app's to log.
    void (() => operators.run(session, context, { action: "suspend", target: project, act }));
    // @ts-expect-error Another app's prefix is not this app's.
    void (() => operators.run(session, context, { action: "demo:delete-project", target: project, act }));
    void (() =>
      operators.run(session, context, {
        // @ts-expect-error Another app's target kind is not this app's (an overloaded call reports it at the first property).
        action: "forge:delete-project",
        target: async () => ({ target: { kind: "demo:project", id: "project-1" } }),
        act,
      }));
    const onRecord = await operators.run(session, context, {
      action: "forge:transfer-projects",
      target: async () => ({ target: { kind: "record", id: personId }, recordId: personId }),
      act,
    });
    expect(onRecord).toEqual({ ok: true, value: "deleted" });
  });

  it("refuses a name outside its prefix at run time, before the entry and the work", async () => {
    const { operator, personId, operators, log, ctx } = await deployment();
    let worked = 0;
    const act = async () => {
      worked++;
      return "deleted";
    };
    const named = (action: string, kind: string) =>
      operators.run(operator.session, ctx(operator), {
        action: action as "forge:x",
        target: async () => ({ target: { kind: kind as "forge:x", id: "project-1" }, recordId: personId }),
        act,
      });

    const cases: [string, string][] = [
      ["suspend", "forge:project"],
      ["demo:delete-project", "forge:project"],
      ["forge:", "forge:project"],
      ["forge:delete-project", "demo:project"],
      ["forge:delete-project", "forge:"],
      ["forge:delete-project", "project"],
    ];
    // After the prefix, a name follows the prefix's own pattern: a lowercase letter, then lowercase letters,
    // digits or hyphens.
    for (const name of [
      "forge:a:b",
      "forge: ",
      "forge:delete project",
      "forge:delete\u0007",
      "forge:Delete",
      "forge:1x",
      "forge:-x",
    ]) {
      cases.push([name, "forge:project"], ["forge:delete-project", name]);
    }
    for (const [action, kind] of cases) {
      await expect(named(action, kind), `${action} on ${kind}`).rejects.toThrow(/prefix/);
    }
    // A check that changes the target after it was found cannot get another kind into the entry.
    await expect(
      operators.run(operator.session, ctx(operator), {
        action: "forge:delete-project",
        target: async () => ({ target: { kind: "forge:project", id: "project-1" } }),
        check: async (found) => {
          (found.target as { kind: string }).kind = "demo:project";
          return null;
        },
        act,
      }),
    ).rejects.toThrow(/prefix/);
    expect(worked).toBe(0);
    expect(await log().list()).toEqual([]);
  });

  it("refuses an app prefix that is not a short lowercase name", async () => {
    const { passkeys } = await deployment();
    const roles: OperatorRoles = { callerIsOperator: async () => false, recordRole: async () => "not-operator" };
    for (const appPrefix of ["", "Forge", "forge:", "for ge", "1forge"]) {
      expect(() => createOperators({ passkeys, roles, appPrefix }), JSON.stringify(appPrefix)).toThrow(/prefix/);
    }
    expect(() => createOperators({ passkeys, roles, appPrefix: "my-forge2" })).not.toThrow();
  });
});

describe("a declared unlogged operator read", () => {
  it("runs after the role and step-up checks and writes no entry", async () => {
    const { operator, unsteppedOperator, person, operators, log, ctx } = await deployment();
    let read = 0;
    const tier0 = { unlogged: "tier-0" as const, read: async () => ++read };
    const ownLog = { unlogged: "operator-log" as const, read: async () => ++read };

    const refused = [
      await operators.run(unsteppedOperator.session, ctx(unsteppedOperator), tier0),
      await operators.run(unsteppedOperator.session, ctx(unsteppedOperator), ownLog),
      await operators.memberNames(unsteppedOperator.session, ctx(unsteppedOperator)),
      await operators.logEntries(unsteppedOperator.session, ctx(unsteppedOperator)),
      await operators.run(person.session, ctx(person), tier0),
      await operators.run(undefined, ctx(operator), ownLog),
    ].map((outcome) => (outcome.ok ? "ok" : outcome.refusal));
    expect(refused).toEqual([
      "step-up-required",
      "step-up-required",
      "step-up-required",
      "step-up-required",
      "not-operator",
      "not-logged-in",
    ]);
    expect(read).toBe(0);

    expect(await operators.run(operator.session, ctx(operator), tier0)).toEqual({ ok: true, value: 1 });
    expect(await operators.run(operator.session, ctx(operator), ownLog)).toEqual({ ok: true, value: 2 });
    expect((await operators.memberNames(operator.session, ctx(operator))).ok).toBe(true);
    expect(await operators.logEntries(operator.session, ctx(operator))).toEqual({ ok: true, value: [] });
    expect(await log().list()).toEqual([]);
  });
});

describe("a rebind link an app issues with no operator", () => {
  /** A deployment whose app declares two names, one of them allowed to issue links for operators. */
  async function issuing(bindings: typeof env = env) {
    const deployed = await deployment();
    const operators = createOperators({
      passkeys: deployed.passkeysOn(bindings),
      roles: deployed.roles,
      appPrefix: "acme",
      rebindIssuers: { "acme:billing-support": {}, "acme:host-recovery": { operatorRecords: true } },
    });
    return { ...deployed, operators };
  }

  /** The entry a link issued under a declared name leaves. */
  const issuedEntry = (name: string, recordId: RecordId) => ({
    by: { kind: "app", name },
    action: "create-rebind-link",
    target: { kind: "record", id: recordId },
    recordId,
    at: expect.any(Number),
  });

  it("rebinds the member, and shows in their history under the declared name", async () => {
    const { app, operator, by, person, personName, personId, operators, ctx } = await issuing();

    const issued = await operators.issueRebindLink(ctx(person), "acme:billing-support", personId);

    // The link and nothing of the member's state or counts.
    expect(issued).toEqual({ ok: true, value: expect.stringContaining(`${personId}.`) });
    const newDevice = app.browser();
    const rebound = await newDevice.rebind(`${ORIGIN}/rebind#${issued.ok && issued.value}`);
    expect(rebound).toMatchObject({ result: "ok", recordId: personId });
    expect(await newDevice.json(newDevice.get("/me"))).toMatchObject({ recordId: personId });
    const looked = await operators.lookup(operator.session, ctx(operator), personName);
    expect(looked.ok && looked.value.entries).toEqual([
      issuedEntry("acme:billing-support", personId),
      expect.objectContaining({ by, action: "lookup" }),
    ]);
  });

  it("is refused before any entry or link for an undeclared name, an unknown record or an operator's record", async () => {
    const { person, personId, operatorId, operators, log, ctx, linkOutstanding } = await issuing();
    const issue = (issuer: string, recordId: unknown) =>
      operators.issueRebindLink(ctx(person), issuer as "acme:x", recordId);

    for (const undeclared of ["acme:billing", "billing-support", "demo:billing-support", "constructor", ""]) {
      await expect(issue(undeclared, personId), undeclared).rejects.toThrow(TypeError);
      // The name is checked before the record, so an unknown record does not hide the mistake.
      await expect(issue(undeclared, crypto.randomUUID()), undeclared).rejects.toThrow(/declare/);
    }
    for (const unknown of [crypto.randomUUID(), "not a record id", undefined]) {
      expect(await issue("acme:billing-support", unknown)).toEqual({ ok: false, refusal: "not-found" });
    }
    expect(await issue("acme:billing-support", operatorId)).toEqual({ ok: false, refusal: "operator-record" });

    expect(await log().list()).toEqual([]);
    expect(await linkOutstanding(personId)).toBe(false);
    expect(await linkOutstanding(operatorId)).toBe(false);
  });

  it("cannot be issued by an app that declares no names", async () => {
    const { person, personId, passkeys, roles, log, ctx, linkOutstanding } = await issuing();
    const undeclared = createOperators({ passkeys, roles, appPrefix: "acme" });

    await expect(undeclared.issueRebindLink(ctx(person), "acme:billing-support", personId)).rejects.toThrow(TypeError);

    expect(await log().list()).toEqual([]);
    expect(await linkOutstanding(personId)).toBe(false);
  });

  it("is made for an operator's record under a name allowed it", async () => {
    const { person, operatorId, operators, log, ctx, linkOutstanding } = await issuing();

    const issued = await operators.issueRebindLink(ctx(person), "acme:host-recovery", operatorId);

    expect(issued).toEqual({ ok: true, value: expect.stringContaining(`${operatorId}.`) });
    expect(await log().list()).toEqual([issuedEntry("acme:host-recovery", operatorId)]);
    expect(await linkOutstanding(operatorId)).toBe(true);
  });

  it("is not made when its entry cannot be written", async () => {
    const failing = { ...env, OPERATOR_LOG: rejecting(env.OPERATOR_LOG, "append") };
    const { person, personId, operators, log, ctx, linkOutstanding } = await issuing(failing);

    await expect(operators.issueRebindLink(ctx(person), "acme:billing-support", personId)).rejects.toThrow(
      /append failed/,
    );

    expect(await linkOutstanding(personId)).toBe(false);
    expect(await log().list()).toEqual([]);
  });

  it("is issued only under names the app declared at setup, in the app's prefix and its pattern", async () => {
    const { passkeys, roles, person, personId, ctx } = await issuing();
    const declaring = (name: string) =>
      createOperators({ passkeys, roles, appPrefix: "acme", rebindIssuers: { [name as "acme:x"]: {} } });
    for (const name of ["billing-support", "demo:billing-support", "acme:", "acme:Billing", "acme:a:b", "acme:a b"]) {
      expect(() => declaring(name), name).toThrow(TypeError);
      expect(() => declaring(name), name).toThrow(/prefix/);
    }
    void (() =>
      createOperators({
        passkeys,
        roles,
        appPrefix: "acme",
        // @ts-expect-error Another app's prefix is not this app's.
        rebindIssuers: { "demo:billing-support": {} },
      }));

    // What was declared at setup stands, whatever becomes of the object it was given in.
    const rebindIssuers: Record<`acme:${string}`, { operatorRecords?: boolean }> = { "acme:billing-support": {} };
    const operators = createOperators({ passkeys, roles, appPrefix: "acme", rebindIssuers });
    rebindIssuers["acme:added-later"] = {};
    await expect(operators.issueRebindLink(ctx(person), "acme:added-later", personId)).rejects.toThrow(TypeError);
  });
});

describe("an operator action on an operator's record", () => {
  it("makes no rebind link for another operator or for the caller, and writes no entry", async () => {
    const { operator, operatorId, unsteppedId, operators, log, ctx, linkOutstanding } = await deployment();

    for (const recordId of [unsteppedId, operatorId]) {
      expect(await operators.createRebindLink(operator.session, ctx(operator), recordId)).toEqual({
        ok: false,
        refusal: "operator-record",
      });
      expect(await linkOutstanding(recordId)).toBe(false);
    }
    expect(await log().list()).toEqual([]);
  });

  it("suspends and resumes another operator, ending their sessions, with an entry for each", async () => {
    const { operator, by, unsteppedOperator, unsteppedId, operators, log, ctx } = await deployment();

    const suspended = await operators.suspend(operator.session, ctx(operator), unsteppedId);

    expect(suspended).toMatchObject({
      ok: true,
      value: { member: { summary: { suspendedAt: expect.any(Number), sessions: 0 } } },
    });
    expect((await unsteppedOperator.get("/me")).status).toBe(401);
    const resumed = await operators.resume(operator.session, ctx(operator), unsteppedId);
    expect(resumed).toMatchObject({ ok: true, value: { member: { summary: { suspendedAt: null } } } });
    expect((await unsteppedOperator.login()).recordId).toBe(unsteppedId);
    const target = { kind: "record", id: unsteppedId };
    expect(await log().listFor(unsteppedId)).toEqual(
      ["suspend", "resume"].map((action) => expect.objectContaining({ by, action, target })),
    );
  });
});

describe("roles that cannot tell whether a record is an operator's", () => {
  /** Operators whose roles know the caller, and answer `role` for any record. */
  async function answering(role: unknown) {
    const deployed = await deployment();
    const operators = createOperators({
      passkeys: deployed.passkeys,
      roles: { ...deployed.roles, recordRole: async () => role as RecordRole },
      appPrefix: "acme",
      rebindIssuers: { "acme:billing-support": {} },
    });
    return { ...deployed, operators };
  }

  // The last ones are no answer the types allow: a value cast past them lets nothing through.
  it.each(["unknown", undefined, null, false, true, "", "member"])(
    "refuse a rebind link and a removal when they answer %j, leaving no entry",
    async (role) => {
      const { operator, person, personId, operators, log, ctx, summary } = await answering(role);
      const unchanged = await summary(personId);

      const refusals = [
        await operators.createRebindLink(operator.session, ctx(operator), personId),
        await operators.remove(operator.session, ctx(operator), personId),
        await operators.issueRebindLink(ctx(person), "acme:billing-support", personId),
      ];

      expect(refusals).toEqual(Array(3).fill({ ok: false, refusal: "operator-unknown" }));
      expect(await log().list()).toEqual([]);
      expect(unchanged).toMatchObject({ rebindLinkOutstanding: false, removedAt: null });
      expect(await summary(personId)).toEqual(unchanged);
    },
  );

  it("are not asked under a name allowed operator records, which issues a link for an operator", async () => {
    const { person, operatorId, passkeys, roles, log, ctx, linkOutstanding } = await deployment();
    const asked: RecordId[] = [];
    const operators = createOperators({
      passkeys,
      roles: { ...roles, recordRole: async (recordId) => (asked.push(recordId), "unknown") },
      appPrefix: "acme",
      rebindIssuers: { "acme:host-recovery": { operatorRecords: true } },
    });

    const issued = await operators.issueRebindLink(ctx(person), "acme:host-recovery", operatorId);

    expect(issued).toEqual({ ok: true, value: expect.stringContaining(`${operatorId}.`) });
    expect(asked).toEqual([]);
    expect(await log().list()).toHaveLength(1);
    expect(await linkOutstanding(operatorId)).toBe(true);
  });
});

describe("a rebind link for a suspended or removed member", () => {
  type Change = "suspend" | "remove";
  const STATES: [state: string, changes: Change[], refusal: "suspended" | "removed"][] = [
    ["suspended", ["suspend"], "suspended"],
    ["removed", ["remove"], "removed"],
    ["both suspended and removed", ["suspend", "remove"], "removed"],
  ];

  /**
   * A deployment whose app declares two names, one of them allowed operator
   * records, on `bindings`. `change` suspends or removes a record on its own
   * object, so it writes no entry, and `makers` are the three ways to make a link.
   */
  async function making(bindings: (deployed: Awaited<ReturnType<typeof deployment>>) => typeof env = () => env) {
    const deployed = await deployment();
    const { operator, person, ctx } = deployed;
    const operators = createOperators({
      passkeys: deployed.passkeysOn(bindings(deployed)),
      roles: deployed.roles,
      appPrefix: "acme",
      rebindIssuers: { "acme:billing-support": {}, "acme:host-recovery": { operatorRecords: true } },
    });
    const makers = {
      operator: (recordId: RecordId) => operators.createRebindLink(operator.session, ctx(operator), recordId),
      "declared name": (recordId: RecordId) =>
        operators.issueRebindLink(ctx(person), "acme:billing-support", recordId),
      "name allowed operator records": (recordId: RecordId) =>
        operators.issueRebindLink(ctx(person), "acme:host-recovery", recordId),
    };
    return { ...deployed, makers };
  }

  const change = async (storagePrefix: string, recordId: RecordId, changes: Change[]) => {
    const record = identityRecords(env.IDENTITY_RECORDS, storagePrefix)(recordId);
    for (const method of changes) expect((await record[method](Date.now())).ok).toBe(true);
  };

  it.each(STATES)("is refused when they are %s, leaving no entry and no link", async (_state, changes, refusal) => {
    const { app, personId, makers, log, linkOutstanding } = await making();
    await change(app.storagePrefix, personId, changes);

    for (const [maker, make] of Object.entries(makers)) {
      expect(await make(personId), maker).toEqual({ ok: false, refusal });
    }

    expect(await log().list()).toEqual([]);
    expect(await linkOutstanding(personId)).toBe(false);
  });

  it("is refused as an operator's record first, where those are refused", async () => {
    const { app, unsteppedId, makers, log } = await making();
    await change(app.storagePrefix, unsteppedId, ["suspend"]);

    expect(await makers.operator(unsteppedId)).toEqual({ ok: false, refusal: "operator-record" });
    expect(await makers["declared name"](unsteppedId)).toEqual({ ok: false, refusal: "operator-record" });
    expect(await makers["name allowed operator records"](unsteppedId)).toEqual({ ok: false, refusal: "suspended" });
    expect(await log().list()).toEqual([]);
  });

  it.each(STATES)(
    "is not made when they become %s after the check, and the entry stands for an undone action",
    async (_state, changes, refusal) => {
      for (const maker of ["operator", "declared name", "name allowed operator records"] as const) {
        const { personId, makers, log, linkOutstanding } = await making(({ app, log, personId }) => ({
          ...env,
          OPERATOR_LOG: overriding(env.OPERATOR_LOG, {
            append: async (entry) => {
              await log().append(entry);
              await change(app.storagePrefix, personId, changes);
            },
          }),
        }));

        expect(await makers[maker](personId), maker).toEqual({ ok: false, refusal });

        expect(await log().list(), maker).toEqual([
          expect.objectContaining({ action: "create-rebind-link", recordId: personId }),
        ]);
        expect(await linkOutstanding(personId), maker).toBe(false);
      }
    },
  );
});

describe("an app's operator roles", () => {
  it("answer both questions, or do not compile", () => {
    void ((passkeys: Passkeys) => {
      const callerIsOperator = async () => true;
      const recordRole = async () => "not-operator" as const;
      createOperators({ passkeys, roles: { callerIsOperator, recordRole }, appPrefix: "acme" });
      // @ts-expect-error Roles say whether a given record is an operator's, whoever is asking.
      createOperators({ passkeys, roles: { callerIsOperator }, appPrefix: "acme" });
      // @ts-expect-error Roles say whether the caller is an operator.
      createOperators({ passkeys, roles: { recordRole }, appPrefix: "acme" });
    });
  });
});

describe("the operator actions", () => {
  /** The names an app could otherwise reach an operator action or its storage through, past the pipeline. */
  const OPERATOR_INTERNALS = [
    "suspend",
    "remove",
    "resume",
    "createRebindLink",
    "recordSummary",
    "memberNames",
    "allowRetiredMemberName",
    "storagePrefix",
  ];

  it("are not on the passkeys an app holds, so only the pipeline reaches them", () => {
    const passkeys = createPasskeys(env, {
      rp: { id: env.RP_ID, name: env.RP_NAME, origin: env.ORIGIN },
      refusalFloorMs: 0,
      storagePrefix: crypto.randomUUID(),
    });

    for (const name of OPERATOR_INTERNALS) expect(name in passkeys, name).toBe(false);
    void (() => {
      // @ts-expect-error Suspending a member is an operator action.
      void passkeys.suspend;
      // @ts-expect-error Removing a member is an operator action.
      void passkeys.remove;
      // @ts-expect-error Resuming a member is an operator action.
      void passkeys.resume;
      // @ts-expect-error A rebind link is an operator action.
      void passkeys.createRebindLink;
      // @ts-expect-error A member's state and counts are an operator's logged lookup.
      void passkeys.recordSummary;
      // @ts-expect-error The list of every member name is an operator read.
      void passkeys.memberNames;
      // @ts-expect-error Allowing a retired name again is an operator action.
      void passkeys.allowRetiredMemberName;
      // @ts-expect-error The storage prefix stays inside the library.
      void passkeys.storagePrefix;
    });
  });

  it("refuse passkeys that createPasskeys did not build", async () => {
    const { passkeys, roles } = await deployment();
    const copied = { ...passkeys };

    expect(() => createOperators({ passkeys: copied, roles, appPrefix: "forge" })).toThrow(TypeError);
    expect(() => createOperators({ passkeys: copied, roles, appPrefix: "forge" })).toThrow(/createPasskeys/);
  });
});
