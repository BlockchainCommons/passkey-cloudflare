import {
  TestBrowser,
  softwareAuthenticator,
  type Answering,
  type SoftwareAuthenticator,
  type Target,
} from "passkey-cloudflare/testing";
import type { PublicKeyCredentialHint } from "passkey-cloudflare/browser";
import { DemoClient, type Prepared } from "../browser/demo-client.ts";

// The demo's test browser: the library's generic one (cookie jar, source
// address, requests), with the demo client and its ceremonies on top.
// Nothing here may depend on the Workers test runtime.

export { softwareAuthenticator, uniqueName, type Answering, type Target } from "passkey-cloudflare/testing";

/** What a test expects to succeed: its answer, or an error naming the outcome. */
async function accepted<T>(outcome: ({ result: "ok" } & T) | { result: string; response?: Response }): Promise<T> {
  if (outcome.result === "ok") return outcome as T;
  const response = "response" in outcome ? outcome.response : undefined;
  throw new Error(response ? `${response.status} ${await response.text()}` : outcome.result);
}

/** One browser: a cookie jar, a source address, an authenticator and the demo client. */
export class Browser extends TestBrowser {
  /** The demo client, sending through this browser's cookie jar and source address. */
  readonly client: DemoClient;

  // A plain field, not a parameter property, so that Node can strip the types
  // when a script imports this file.
  constructor(app: Target, authenticator: SoftwareAuthenticator) {
    super(app, authenticator);
    this.client = this.clientAnswering();
  }

  /** A demo client on this browser, its authenticator answering as `answering` says. */
  clientAnswering(answering: Answering = {}): DemoClient {
    return new DemoClient(
      { origin: this.app.origin, fetch: (request) => this.send(request) },
      softwareAuthenticator(this.authenticator, answering),
    );
  }

  /** Register a new person and return what the server answered. */
  async register(memberName: string) {
    return accepted(await this.client.register(memberName));
  }

  async login(credentialId?: string) {
    return accepted(await this.clientAnswering({ credentialId }).login());
  }

  async stepUp() {
    return accepted(await this.client.stepUp());
  }

  async approve(text: string, credentialIds?: string[]) {
    return accepted(await this.client.approve(text, credentialIds));
  }

  /** Add a passkey, stepping up first if the session needs it. */
  async enrol(hint?: PublicKeyCredentialHint) {
    return accepted(await this.client.enrol(hint));
  }

  /** Recover onto this browser's authenticator with a member name and a code. */
  async recover(memberName: string, code: string) {
    return this.client.recover(memberName, code);
  }

  /** Bind a new passkey with a rebind link, as the operator gave it. */
  async rebind(link: string) {
    return this.client.rebind(new URL(link).hash.slice(1));
  }
}

/** A ceremony's prepared request, which the test sends itself; any other outcome fails the test. */
export function prepared(outcome: Prepared | { result: string }): { path: string; body: unknown } {
  if (outcome.result !== "prepared") throw new Error(`expected a prepared request, got ${outcome.result}`);
  const { path, body } = outcome as Prepared;
  return { path, body };
}

/** The server's answer to a ceremony the test expects refused; any other outcome fails the test. */
export function refusal(outcome: { result: string; response?: Response }): Response {
  if (outcome.result !== "refused" || !outcome.response) throw new Error(`expected a refusal, got ${outcome.result}`);
  return outcome.response;
}
