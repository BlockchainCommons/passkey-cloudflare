import { describe, expect, it } from "vitest";
import { DemoClient, type Authenticator, type GetMode } from "../browser/demo-client.ts";
import { operatorRolesFromSecret } from "../src/operator.ts";
import { ALREADY_REGISTERED, Flows, MAKING_PASSKEY, STEPPING_UP } from "../browser/flows.ts";
import { APPLE_PASSWORDS_AAGUID } from "./aaguids.ts";
import { softwareAuthenticator, type Browser } from "./browser.ts";
import { testApp, uniqueName, type HarnessOptions } from "./harness.ts";

const SITE = "passkeydemo.gordianstack.com";

/** The demo's flows on `browser`, its authenticator replaced in part by `answering`. */
function flowsOn(browser: Browser, answering: Partial<Authenticator> = {}) {
  const software = softwareAuthenticator(browser.authenticator);
  const client = new DemoClient(
    { origin: browser.app.origin, fetch: (request) => browser.send(request) },
    { ...software, ...answering },
  );
  return new Flows(client, SITE);
}

const declining: Partial<Authenticator> = {
  create: async () => ({ result: "not-created" }),
  get: async () => ({ result: "not-found" }),
};

/** A signed-in person whose session has not stepped up, and an operator who can look them up. */
async function signedIn(options: HarnessOptions = {}) {
  const app = testApp(options);
  const operator = app.browser();
  const { recordId: operatorId } = await operator.register(uniqueName("operator"));
  app.vars.OPERATOR_RECORD_IDS = operatorId;
  const person = app.browser();
  const personName = uniqueName("person");
  const { recordId: personId } = await person.register(personName);
  return { app, operator, person, personName, personId };
}

describe("the demo's flows", () => {
  it("tell a declined step-up as Cancelled, from every session-gated action", async () => {
    const { person, operator, personName, personId } = await signedIn();
    const flows = flowsOn(person, declining);
    const operatorFlows = flowsOn(operator, declining);
    const label = (await person.client.credentials())[0]!.label;

    const told = [
      await flows.addPasskey(),
      await flows.revoke(label),
      await flows.rotateCodes(),
      await flows.logoutElsewhere(),
      await operatorFlows.lookUpMember(personName),
      await operatorFlows.operatorAction("suspend", { memberName: personName, recordId: personId }),
    ];

    expect(told).toEqual(Array(6).fill({ result: "told", message: "Cancelled.", declined: true }));
  });

  it("tell an approval that was signed, declined or refused", async () => {
    const { person } = await signedIn();
    const text = "Ship the release";

    expect(await flowsOn(person).approve(text)).toEqual({
      result: "told",
      message: "Approved. Your passkey signed the text's digest; anyone with its public key can check the signature.",
      declined: false,
    });
    expect(await flowsOn(person, declining).approve(text)).toEqual({
      result: "told",
      message: "Cancelled.",
      declined: true,
    });
    expect(
      await flowsOn(person, {
        get: softwareAuthenticator(person.authenticator, { tamper: { badSignature: true } }).get,
      }).approve(text),
    ).toEqual({ result: "told", message: "The approval was refused.", declined: false });
  });

  it("tell a ceremony that made no passkey why, in its own words", async () => {
    const app = testApp();
    const name = uniqueName();

    expect(await flowsOn(app.browser(), declining).register(name)).toEqual({
      result: "told",
      message: "Registration cancelled.",
      declined: true,
    });
    expect(
      await flowsOn(app.browser(), { create: async () => ({ result: "already-registered" }) }).register(name),
    ).toEqual({ result: "told", message: ALREADY_REGISTERED, declined: true });
  });

  it("tell a passkey the page lacked focus for to press again, not as declined", async () => {
    const notFocused: Partial<Authenticator> = { create: async () => ({ result: "not-focused" }) };
    const { app, operator, person, personName, personId } = await signedIn();
    await operator.stepUp();
    const { link } = await operator.json(operator.post("/operator/rebind-links", { recordId: personId }));
    const pressAgain = (message: string) => ({ result: "told", message, declined: false });

    // The person's session has not stepped up, so adding a passkey steps up first.
    expect(await flowsOn(person, notFocused).addPasskey()).toEqual(
      pressAgain("Step-up done. Press the Add a passkey button again."),
    );
    expect(await flowsOn(app.browser(), notFocused).register(uniqueName())).toEqual(
      pressAgain("The page was not ready for a passkey. Press Register with a passkey again."),
    );
    expect(await flowsOn(app.browser(), notFocused).recover(personName, "ur:seed/unused")).toEqual(
      pressAgain("The page was not ready for a passkey. Press Recover with a new passkey again."),
    );
    expect(await flowsOn(app.browser(), notFocused).rebind(new URL(link).hash.slice(1))).toEqual(
      pressAgain("The page was not ready for a passkey. Press Create a passkey again."),
    );
  });

  it("tell Continue that used no passkey from one that was not accepted", async () => {
    const app = testApp();
    const browser = app.browser();
    await browser.register(uniqueName());

    expect(await flowsOn(app.browser(), declining).continueWithPasskey()).toEqual({ result: "no-passkey" });
    expect(
      await flowsOn(browser, {
        get: softwareAuthenticator(browser.authenticator, { tamper: { badSignature: true } }).get,
      }).continueWithPasskey(),
    ).toEqual({
      result: "not-accepted",
    });
  });

  it("ask through the browser's sheet once a Continue has used no passkey", async () => {
    const app = testApp();
    const browser = app.browser();
    await browser.register(uniqueName());
    const software = softwareAuthenticator(browser.authenticator);
    const asked: GetMode[] = [];
    // The browser holds no passkey of its own here, so only its sheet finds the one elsewhere.
    const flows = flowsOn(browser, {
      get: (options, mode) => {
        asked.push(mode);
        return mode === "find" ? Promise.resolve({ result: "not-found" }) : software.get(options, mode);
      },
    });

    expect(await flows.continueWithPasskey()).toEqual({ result: "no-passkey" });
    expect(await flows.continueWithPasskey()).toEqual({ result: "signed-in" });
    expect(asked).toEqual(["find", "use"]);
  });

  it("log in with a passkey picked from autofill, asked for under the autofill request's signal", async () => {
    const app = testApp();
    const browser = app.browser();
    await browser.register(uniqueName());
    const software = softwareAuthenticator(browser.authenticator);
    const asked: GetMode[] = [];
    const flows = flowsOn(browser, {
      get: (options, mode) => {
        asked.push(mode);
        return software.get(options, mode);
      },
    });

    expect(await flows.autofill()).toEqual({ result: "signed-in" });
    expect(asked).toEqual([{ autofill: expect.any(AbortSignal) }]);
    expect((asked[0] as { autofill: AbortSignal }).autofill.aborted).toBe(false);
    expect(await browser.client.me()).not.toBeNull();
  });

  it("tell nothing when the autofill request's login options are refused", async () => {
    const browser = testApp().browser();
    const asked: GetMode[] = [];
    const client = new DemoClient(
      {
        origin: browser.app.origin,
        fetch: (request) =>
          request.url.endsWith("/auth/login/options")
            ? Promise.resolve(new Response(null, { status: 429 }))
            : browser.send(request),
      },
      {
        ...softwareAuthenticator(browser.authenticator),
        get: async (_options, mode) => (asked.push(mode), { result: "not-found" }),
      },
    );

    expect(await new Flows(client, SITE).autofill()).toEqual({ result: "no-passkey" });
    expect(asked).toEqual([]);
  });

  it("abort the autofill request on stopAutofill, and tell it as no passkey", async () => {
    let signal: AbortSignal | undefined;
    const flows: Flows = flowsOn(testApp().browser(), {
      get: async (_options, mode) => {
        signal = typeof mode === "object" ? mode.autofill : undefined;
        flows.stopAutofill();
        return { result: "not-found" };
      },
    });

    expect(await flows.autofill()).toEqual({ result: "no-passkey" });
    expect(signal?.aborted).toBe(true);
  });

  it("return a registration's codes as the codes pane shows and copies them", async () => {
    const app = testApp();
    const name = uniqueName();

    const flows = flowsOn(app.browser());
    const registered = await flows.register(name);

    if (registered.result !== "registered") throw new Error(registered.result);
    const codes = await flows.codes(registered);
    expect(codes.header).toEqual([
      `Recovery codes for ${SITE}`,
      `Member name: ${name}`,
      expect.stringMatching(/^Issued: /),
    ]);
    expect(codes.forms.code).toEqual(registered.recoveryCodes);
    expect(codes.forms.bip39).toEqual(registered.recoveryCodeBip39);
    expect(codes.forms.bytewords).toEqual(registered.recoveryCodeWords);
    // The text to keep is in the form shown, and only that form.
    for (const form of ["code", "bip39", "bytewords"] as const) {
      expect(codes.text[form]).toContain(`1. ${codes.forms[form][0]}`);
      for (const other of ["code", "bip39", "bytewords"] as const) {
        if (other !== form) expect(codes.text[form]).not.toContain(codes.forms[other][0]);
      }
    }
  });

  it("show the member a lookup found, with what the lookup noted", async () => {
    const { operator, personName, personId } = await signedIn();
    await operator.stepUp();

    const found = await flowsOn(operator).lookUpMember(personName);

    expect(found).toMatchObject({ result: "member", member: { memberName: personName, recordId: personId }, note: "" });
    expect(await flowsOn(operator).lookUpMember(uniqueName())).toEqual({ result: "noted", note: "No such member" });
  });

  it("tell why an operator's record gets no rebind link and no removal, in the action's own words", async () => {
    const { app, operator, personName, personId } = await signedIn();
    app.vars.OPERATOR_RECORD_IDS += `,${personId}`;
    const member = { memberName: personName, recordId: personId };

    expect(await flowsOn(operator).operatorAction("rebind", member)).toEqual({
      result: "noted",
      note: "Operators can't be sent a rebind link. Take them off the operator list first.",
    });
    expect(await flowsOn(operator).operatorAction("remove", member)).toEqual({
      result: "noted",
      note: "Operators can't be removed. Take them off the operator list first.",
    });
  });

  it("tell why a suspended or a removed member gets no rebind link", async () => {
    const { operator, personName, personId } = await signedIn();
    const member = { memberName: personName, recordId: personId };
    const flows = flowsOn(operator);

    expect(await flows.operatorAction("suspend", member)).toMatchObject({ result: "member" });
    expect(await flows.operatorAction("rebind", member)).toEqual({
      result: "noted",
      note: `No rebind link was made: ${personName} is suspended. Resume them first.`,
    });
    expect(await flows.operatorAction("remove", member)).toMatchObject({ result: "member" });
    expect(await flows.operatorAction("rebind", member)).toEqual({
      result: "noted",
      note: `No rebind link was made: ${personName} is removed, and a removed member can't be sent one.`,
    });
  });

  it("tell that the app cannot say whether the member is an operator, in the action's own words", async () => {
    const { operator, personName, personId } = await signedIn({
      operatorRoles: (call) => ({ ...operatorRolesFromSecret(call), recordRole: async () => "unknown" }),
    });
    const member = { memberName: personName, recordId: personId };

    expect(await flowsOn(operator).operatorAction("rebind", member)).toEqual({
      result: "noted",
      note: `No rebind link was made: the app can't tell whether ${personName} is an operator.`,
    });
    expect(await flowsOn(operator).operatorAction("remove", member)).toEqual({
      result: "noted",
      note: `Nothing was removed: the app can't tell whether ${personName} is an operator.`,
    });
  });

  it("tell a revoked passkey's holder to delete it from the provider it names, else their security key, or else their password manager", async () => {
    const revokeFrom = async (browser: Browser) => {
      await browser.register(uniqueName());
      await browser.stepUp();
      await browser.enrol();
      const label = (await browser.client.credentials())[0]!.label;
      return flowsOn(browser).revoke(label);
    };
    const app = testApp();

    expect(await revokeFrom(app.browser({ transports: ["usb"] }))).toMatchObject({
      message: expect.stringMatching(/^Revoked .+\. Delete '.+' from your security key too; it no longer logs in\.$/),
    });
    expect(await revokeFrom(app.browser({ aaguid: APPLE_PASSWORDS_AAGUID, transports: ["usb"] }))).toMatchObject({
      message: expect.stringMatching(/ from Apple Passwords too; /),
    });
    expect(await revokeFrom(app.browser())).toMatchObject({
      message: expect.stringMatching(/ from your password manager too; /),
    });
  });

  it("tell a step-up while it runs, from an action that needs one, and nothing once it ends", async () => {
    const { person } = await signedIn();
    const software = softwareAuthenticator(person.authenticator);
    const told: string[] = [];
    const toldAt: Record<string, string | undefined> = {};
    const flows = flowsOn(person, {
      get: (options, mode) => ((toldAt.get = told.at(-1)), software.get(options, mode)),
      create: (options) => ((toldAt.create = told.at(-1)), software.create(options)),
    });
    flows.onStep = (message) => told.push(message);

    expect(await flows.addPasskey()).toMatchObject({ message: expect.stringMatching(/^Added passkey /) });
    // The step-up's passkey is asked for while the step is told; the new passkey is made after it ends.
    expect(toldAt).toEqual({ get: STEPPING_UP, create: "" });
    expect(told).toEqual([STEPPING_UP, ""]);

    // Stepped up now, so the next action tells no step at all.
    told.length = 0;
    await flows.rotateCodes();
    expect(told).toEqual([]);
  });

  it("end the step-up's step when the step-up is declined", async () => {
    const { person } = await signedIn();
    const flows = flowsOn(person, declining);
    const told: string[] = [];
    flows.onStep = (message) => told.push(message);

    expect(await flows.logoutElsewhere()).toMatchObject({ message: "Cancelled." });
    expect(told).toEqual([STEPPING_UP, ""]);
  });

  it("tell that a passkey is made next, before register, recover and rebind ask for one", async () => {
    const app = testApp();
    const operator = app.browser();
    app.vars.OPERATOR_RECORD_IDS = (await operator.register(uniqueName("operator"))).recordId;
    const personName = uniqueName("person");
    const { recordId: personId, recoveryCodes } = await app.browser().register(personName);
    await operator.stepUp();
    const { link } = await operator.json(operator.post("/operator/rebind-links", { recordId: personId }));
    const toldAtCreate = async (run: (flows: Flows) => Promise<unknown>) => {
      const browser = app.browser();
      const software = softwareAuthenticator(browser.authenticator);
      let told: string | undefined;
      let toldAt: string | undefined;
      const flows = flowsOn(browser, { create: (options) => ((toldAt = told), software.create(options)) });
      flows.onStep = (message) => (told = message);
      await run(flows);
      return toldAt;
    };

    expect(await toldAtCreate((flows) => flows.register(uniqueName()))).toBe(MAKING_PASSKEY);
    expect(await toldAtCreate((flows) => flows.recover(personName, recoveryCodes[0]!))).toBe(MAKING_PASSKEY);
    expect(await toldAtCreate((flows) => flows.rebind(new URL(link).hash.slice(1)))).toBe(MAKING_PASSKEY);
  });
});
