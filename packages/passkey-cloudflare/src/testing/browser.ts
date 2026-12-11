import type {
  CreateResult,
  FindResult,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
} from "../browser/index.ts";
import { SESSION_COOKIE } from "../http.ts";
import type { SoftwareAuthenticator, Tamper } from "./authenticator.ts";

// A browser as an app's tests drive one, against anything that answers
// requests: the app in the Workers runtime, or a deployed Worker over the
// network. It knows no app's routes, which are the application's (ADR 0006),
// so each app builds its own ceremonies on it. Node loads this file through
// the demo's measurement scripts, so it imports nothing Workers-only and keeps
// to TypeScript that Node can strip.

/** Where a browser sends its requests. */
export interface Target {
  /** The origin the app is loaded from; also the base of every request URL. */
  origin: string;
  fetch(request: Request): Promise<Response>;
  /**
   * True for a real Cloudflare edge, which sets CF-Connecting-IP itself and
   * refuses a request that already carries one.
   */
  edge?: boolean;
}

/** How a software authenticator answers: tampered, or choosing a credential to log in with. */
export interface Answering {
  tamper?: Tamper;
  credentialId?: string;
}

/** An authenticator as a browser client asks it for a passkey, answering in `passkey-cloudflare/browser`'s results. */
export interface BrowserAuthenticator {
  create(options: PublicKeyCredentialCreationOptionsJSON): Promise<CreateResult>;
  /** `mode` is how the client asked (to log in, step up, autofill); a software authenticator answers every way alike. */
  get(options: PublicKeyCredentialRequestOptionsJSON, mode?: unknown): Promise<FindResult>;
}

/** A software authenticator behind a client's authenticator seam. It has no sheet, so it never declines. */
export function softwareAuthenticator(
  authenticator: SoftwareAuthenticator,
  answering: Answering = {},
): BrowserAuthenticator {
  return {
    create: async (options) => ({ result: "created", response: await authenticator.create(options, answering.tamper) }),
    get: async (options) => ({
      result: "found",
      response: await authenticator.get(options, answering.tamper, answering.credentialId),
    }),
  };
}

let ipCounter = 0;

/** One browser: a cookie jar, a source address and an authenticator. */
export class TestBrowser {
  session: string | undefined;
  // Unique per browser, so each has its own rate-limit buckets and failure-log source within an app.
  readonly ip = `2001:db8::${(++ipCounter).toString(16)}`;
  userAgent = "TestBrowser/1.0";

  readonly app: Target;
  readonly authenticator: SoftwareAuthenticator;

  // Plain fields, not parameter properties, so that Node can strip the types.
  constructor(app: Target, authenticator: SoftwareAuthenticator) {
    this.app = app;
    this.authenticator = authenticator;
  }

  /** Send a request as this browser: from its source address, with its session cookie, keeping any it is given. */
  async send(request: Request): Promise<Response> {
    const h = new Headers(request.headers);
    if (!this.app.edge && !h.has("CF-Connecting-IP")) h.set("CF-Connecting-IP", this.ip);
    if (!h.has("User-Agent")) h.set("User-Agent", this.userAgent);
    if (request.method !== "GET" && !h.has("Origin")) h.set("Origin", this.app.origin);
    if (this.session && !h.has("Authorization")) h.set("Cookie", `${SESSION_COOKIE}=${this.session}`);
    const response = await this.app.fetch(new Request(request, { headers: h }));
    const setCookie = response.headers.get("Set-Cookie");
    if (setCookie?.startsWith(`${SESSION_COOKIE}=`)) {
      const value = setCookie.slice(`${SESSION_COOKIE}=`.length).split(";")[0]!;
      this.session = value === "" ? undefined : value;
    }
    return response;
  }

  async request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
    return this.send(
      new Request(this.app.origin + path, {
        method,
        headers: { ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  }

  async post(path: string, body: unknown = {}, headers?: Record<string, string>) {
    return this.request("POST", path, body, headers);
  }

  async get(path: string, headers?: Record<string, string>) {
    return this.request("GET", path, undefined, headers);
  }

  /** The body of a 2xx answer as JSON; any other status throws with the status and body. */
  async json<T = any>(response: Promise<Response> | Response): Promise<T> {
    const r = await response;
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return (await r.json()) as T;
  }

  /** The body of a 2xx answer as text; any other status throws with the status and body. */
  async text(response: Promise<Response> | Response): Promise<string> {
    const r = await response;
    if (!r.ok) throw new Error(`${r.status} ${await r.text()}`);
    return r.text();
  }
}

let nameCounter = 0;
/**
 * A member name no other call returns. A test app holds every record its test
 * registers, and a deployed Worker's storage is shared across runs.
 */
export function uniqueName(prefix = "member"): string {
  return `${prefix}${Date.now().toString(36)}${++nameCounter}`;
}
