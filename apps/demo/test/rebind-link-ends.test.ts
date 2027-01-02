import { env, runInDurableObject } from "cloudflare:test";
import type { RecordId } from "passkey-cloudflare";
import { identityRecords } from "passkey-cloudflare/testing/stores";
import { describe, expect, it } from "vitest";
import { boundState } from "./durable-state.ts";
import { failuresOn } from "./failure-log.ts";
import { prepared, testApp, uniqueName, type Browser } from "./harness.ts";

// A member's rebind links end when the member is suspended or resumed, and
// when one of them is used (ADR 0017). An ended link is refused as a used one.

const REFUSAL = '{"error":"ceremony refused"}';

/** An app with a stepped-up operator and a member who can be sent rebind links. */
async function deployment() {
  const app = testApp();
  const operator = app.browser();
  const { recordId: operatorId } = await operator.register(uniqueName("operator"));
  app.vars.OPERATOR_RECORD_IDS = operatorId;
  await operator.stepUp();
  const memberName = uniqueName("person");
  const { recordId } = await app.browser().register(memberName);

  const act = (path: string) => operator.json(operator.post(path, { recordId }));
  /** A new rebind link's value, as its holder's page reads it. */
  const makeLink = async () => new URL((await act("/operator/rebind-links")).link).hash.slice(1);
  /** The final request of a rebind whose options are already issued, ready to send. */
  const begun = async (link: string) => {
    const device = app.browser();
    return { device, ...prepared(await device.client.rebindRequest(link)) };
  };
  return {
    app,
    recordId,
    makeLink,
    begun,
    suspend: () => act("/operator/suspend"),
    resume: () => act("/operator/resume"),
    rebindWith: async (link: string) => (await app.browser().client.rebind(link)).result,
    linkOutstanding: async () =>
      (await operator.json(operator.post("/operator/lookup", { memberName }))).summary.rebindLinkOutstanding,
    causes: async () => (await failuresOn(app.storagePrefix, recordId)).map(({ cause }) => cause),
  };
}

/** Send a begun rebind, expecting the uniform refusal, no session and nothing bound. */
async function expectRefusedUnbound({ device, path, body }: { device: Browser; path: string; body: unknown }) {
  const before = await boundState(["IDENTITY_RECORDS", "CREDENTIAL_INDEX"]);
  const response = await device.post(path, body);
  expect(response.status).toBe(400);
  expect(await response.text()).toBe(REFUSAL);
  expect(device.session).toBeUndefined();
  expect(await boundState(["IDENTITY_RECORDS", "CREDENTIAL_INDEX"])).toBe(before);
}

describe("a suspension", () => {
  it("ends every unused link, which the resume does not bring back", async () => {
    const { makeLink, begun, suspend, resume, rebindWith, linkOutstanding, causes } = await deployment();
    const links = [await makeLink(), await makeLink()];
    const begunBefore = await begun(links[0]!);

    const suspended = await suspend();
    const resumed = await resume();

    expect(suspended.member.summary.rebindLinkOutstanding).toBe(false);
    expect(resumed.member.summary.rebindLinkOutstanding).toBe(false);
    for (const link of links) expect(await rebindWith(link)).toBe("invalid-link");
    await expectRefusedUnbound(begunBefore);
    expect(await causes()).toEqual(["bad-rebind-link"]);
    expect(await linkOutstanding()).toBe(false);
    // A link made since works.
    expect(await rebindWith(await makeLink())).toBe("ok");
  });

  it("answers an ended link's options as it does a used link's", async () => {
    const { app, makeLink, suspend, resume, rebindWith } = await deployment();
    const answer = async (link: string) => {
      const response = await app.browser().post("/auth/rebind/options", { link });
      return { status: response.status, body: await response.text() };
    };
    const used = await makeLink();
    expect(await rebindWith(used)).toBe("ok");
    const ended = await makeLink();
    await suspend();
    await resume();

    expect(await answer(ended)).toEqual(await answer(used));
  });

  it("is the recorded cause for a rebind begun before it, while it lasts", async () => {
    const { makeLink, begun, suspend, causes } = await deployment();
    const begunBefore = await begun(await makeLink());
    await suspend();

    await expectRefusedUnbound(begunBefore);

    expect(await causes()).toEqual(["suspended"]);
  });
});

describe("a resume", () => {
  it("ends a link still unused on the suspended record", async () => {
    const { app, recordId, makeLink, begun, suspend, resume, rebindWith } = await deployment();
    const link = await makeLink();
    const record = identityRecords(env.IDENTITY_RECORDS, app.storagePrefix)(recordId as RecordId);
    const unused = () =>
      runInDurableObject(record, (_instance, state) =>
        state.storage.sql
          .exec<{ token_hash: string; created_at: number; expires_at: number }>(
            "SELECT token_hash, created_at, expires_at FROM rebind_tokens WHERE used_at IS NULL",
          )
          .toArray(),
      );
    const [row] = await unused();
    const begunBefore = await begun(link);
    await suspend();
    // The library makes no link on a suspended record, so put this one back through storage.
    await runInDurableObject(record, (_instance, state) => {
      state.storage.sql.exec("DELETE FROM rebind_tokens");
      state.storage.sql.exec(
        "INSERT INTO rebind_tokens (token_hash, created_at, expires_at) VALUES (?, ?, ?)",
        row!.token_hash,
        row!.created_at,
        row!.expires_at,
      );
    });
    expect(await unused()).toHaveLength(1);

    const resumed = await resume();

    expect(resumed.member.summary.rebindLinkOutstanding).toBe(false);
    expect(await rebindWith(link)).toBe("invalid-link");
    await expectRefusedUnbound(begunBefore);
  });
});

describe("using a link", () => {
  it("ends the member's other links", async () => {
    const { makeLink, begun, rebindWith, linkOutstanding, causes } = await deployment();
    const [first, second] = [await makeLink(), await makeLink()];
    const begunWithSecond = await begun(second);

    expect(await rebindWith(first)).toBe("ok");

    expect(await linkOutstanding()).toBe(false);
    expect(await rebindWith(second)).toBe("invalid-link");
    await expectRefusedUnbound(begunWithSecond);
    expect(await causes()).toEqual(["bad-rebind-link"]);
  });

  it("ends no link when the record refuses it", async () => {
    const { makeLink, begun, rebindWith, causes } = await deployment();
    const first = await makeLink();
    const [once, again] = [await begun(first), await begun(first)];
    expect((await once.device.post(once.path, once.body)).status).toBe(200);
    const later = await makeLink();

    await expectRefusedUnbound(again);

    expect(await causes()).toEqual(["bad-rebind-link"]);
    expect(await rebindWith(later)).toBe("ok");
  });
});

describe("making a link", () => {
  it("leaves the links made before it working", async () => {
    const { makeLink, begun } = await deployment();
    const links = [await makeLink(), await makeLink()];

    // Options are issued only for a live link, and issuing them uses none.
    for (const link of links) await begun(link);
    const first = await begun(links[0]!);
    expect((await first.device.post(first.path, first.body)).status).toBe(200);
  });
});
