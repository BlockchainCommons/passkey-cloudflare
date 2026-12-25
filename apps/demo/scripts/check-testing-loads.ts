// Fail if a module the measurement scripts import cannot load in Node. Node
// strips types and refuses TypeScript-only syntax such as constructor
// parameter properties. Typecheck, vitest and Playwright accept that syntax,
// so a change to one of these modules, or to a file it imports, can pass them
// all and still break both measurement scripts.
//
//   node scripts/check-testing-loads.ts
//
// `npm test` runs it from apps/demo. It imports the modules directly, never
// measure-refusals.ts or measure-cpu.ts, which run as they load: they deploy a
// Worker when given a host, and exit when given none.

import process from "node:process";

/**
 * Every module of this repo the measurement scripts import at run time, and
 * the functions they use from it. When a script's imports change, change this.
 */
const MODULES: [specifier: string, exports: string[]][] = [
  ["passkey-cloudflare/testing", ["SoftwareAuthenticator"]],
  ["../test/browser.ts", ["Browser", "uniqueName"]],
  ["../test/new-version.ts", ["awaitNewVersion"]],
  ["../test/refusal-arms.ts", ["refusalArms"]],
  ["../test/refusal-timing.ts", ["recommendFloor", "summarize"]],
];

let failed = 0;
for (const [specifier, exports] of MODULES) {
  try {
    const module = (await import(specifier)) as Record<string, unknown>;
    const missing = exports.filter((name) => typeof module[name] !== "function");
    if (missing.length > 0) throw new Error(`loaded, but exports no ${missing.join(", ")}`);
    console.log(`Node load check: ${specifier} loads`);
  } catch (error) {
    console.error(`Node load check: ${specifier} does not load in Node:`);
    console.error(error);
    failed++;
  }
}
if (failed > 0) process.exit(1);
