// Fail if `passkey-cloudflare/testing` cannot load in Node. The measurement
// scripts import it there, and Node strips types and refuses TypeScript-only
// syntax such as constructor parameter properties. Typecheck, vitest and
// Playwright accept that syntax, so a file newly imported by `testing` can
// pass them all and still break every measurement script.
//
//   node scripts/check-testing-loads.ts
//
// `npm test` runs it from apps/demo.

import process from "node:process";

try {
  const testing = await import("passkey-cloudflare/testing");
  if (typeof testing.SoftwareAuthenticator !== "function") {
    throw new Error("loaded, but exports no SoftwareAuthenticator");
  }
} catch (error) {
  console.error("passkey-cloudflare/testing does not load in Node:");
  console.error(error);
  process.exit(1);
}
console.log("passkey-cloudflare/testing loads in Node.");
