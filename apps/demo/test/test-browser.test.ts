import { describe, expect, it } from "vitest";
import { SESSION_COOKIE } from "passkey-cloudflare";
import {
  SoftwareAuthenticator,
  TestBrowser,
  softwareAuthenticator,
  uniqueName,
  type Target,
} from "passkey-cloudflare/testing";

// The generic test browser the library exports, driven against a stub target
// that records what it was sent and answers as each test says.

const ORIGIN = "https://app.example";

function recording(answer: (request: Request) => Response = () => new Response("ok"), edge?: boolean) {
  const sent: Request[] = [];
  const target: Target = {
    origin: ORIGIN,
    edge,
    fetch: async (request) => {
      sent.push(request);
      return answer(request);
    },
  };
  return { sent, target };
}

const browserOn = (target: Target) => new TestBrowser(target, new SoftwareAuthenticator({ origin: ORIGIN }));

describe("TestBrowser", () => {
  it("sends from its source address and user agent, with the target's Origin on a POST", async () => {
    const { sent, target } = recording();
    const browser = browserOn(target);
    await browser.post("/thing", { a: 1 });
    const request = sent[0]!;
    expect(request.url).toBe(`${ORIGIN}/thing`);
    expect(request.headers.get("CF-Connecting-IP")).toBe(browser.ip);
    expect(request.headers.get("User-Agent")).toBe(browser.userAgent);
    expect(request.headers.get("Origin")).toBe(ORIGIN);
    expect(request.headers.get("Content-Type")).toBe("application/json");
    expect(await request.json()).toEqual({ a: 1 });
  });

  it("sends no Origin on a GET and no source address to an edge", async () => {
    const { sent, target } = recording(undefined, true);
    await browserOn(target).get("/thing");
    expect(sent[0]!.headers.has("Origin")).toBe(false);
    expect(sent[0]!.headers.has("CF-Connecting-IP")).toBe(false);
  });

  it("gives each browser its own source address", () => {
    const { target } = recording();
    expect(browserOn(target).ip).not.toBe(browserOn(target).ip);
  });

  it("keeps the session cookie it is given, sends it back, and drops it when cleared", async () => {
    let setCookie = `${SESSION_COOKIE}=abc; Secure; HttpOnly; Path=/`;
    const { sent, target } = recording(() => new Response("ok", { headers: { "Set-Cookie": setCookie } }));
    const browser = browserOn(target);
    await browser.get("/login");
    expect(browser.session).toBe("abc");
    setCookie = `${SESSION_COOKIE}=; Secure; HttpOnly; Path=/; Max-Age=0`;
    await browser.get("/me");
    expect(sent[1]!.headers.get("Cookie")).toBe(`${SESSION_COOKIE}=abc`);
    expect(browser.session).toBeUndefined();
  });

  it("sends no cookie on a request that carries its own Authorization", async () => {
    const { sent, target } = recording();
    const browser = browserOn(target);
    browser.session = "abc";
    await browser.get("/me", { Authorization: "Bearer xyz" });
    expect(sent[0]!.headers.has("Cookie")).toBe(false);
  });

  it("reads a 2xx body as JSON or text, and throws on any other status", async () => {
    const { target } = recording((request) =>
      request.url.endsWith("/bad") ? new Response("nope", { status: 403 }) : Response.json({ ok: true }),
    );
    const browser = browserOn(target);
    expect(await browser.json(browser.get("/good"))).toEqual({ ok: true });
    expect(await browser.text(browser.get("/good"))).toBe('{"ok":true}');
    await expect(browser.json(browser.get("/bad"))).rejects.toThrow("403 nope");
  });
});

describe("softwareAuthenticator", () => {
  it("answers a create and a get in the library's browser results", async () => {
    const authenticator = new SoftwareAuthenticator({ origin: ORIGIN });
    const seam = softwareAuthenticator(authenticator);
    const created = await seam.create({
      challenge: "AAAA",
      rp: { id: "app.example", name: "App" },
      user: { id: "AQID", name: "m", displayName: "m" },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    });
    expect(created.result).toBe("created");
    const found = await seam.get({ challenge: "AAAA", rpId: "app.example" });
    expect(found.result).toBe("found");
  });
});

describe("uniqueName", () => {
  it("never returns the same name twice", () => {
    expect(uniqueName()).not.toBe(uniqueName());
  });
});
