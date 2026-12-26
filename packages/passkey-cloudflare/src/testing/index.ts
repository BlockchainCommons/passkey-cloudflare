// Test-only tooling. Nothing exported here belongs in production code.
export { SoftwareAuthenticator } from "./authenticator.ts";
export type { Algorithm, AuthenticatorOptions, StoredCredential, Tamper } from "./authenticator.ts";
export { encodeCbor } from "./cbor.ts";
// A browser for an app's tests to send requests through, with no app's routes.
export { TestBrowser, softwareAuthenticator, uniqueName } from "./browser.ts";
export type { Answering, BrowserAuthenticator, Target } from "./browser.ts";
// The label-draw seam the library itself draws through, exported so a test can replace it.
export { labelDraws } from "../app-tier/label-draws.ts";
// The RP IDs this isolate has seen match their stored one, exported so a test can clear it.
export { relyingPartyMatches } from "../identity/relying-party-matches.ts";
// Whether this isolate has logged a request with no source address, exported so a test can reset it.
export { missingSourceWarning } from "../app-tier/missing-source-warning.ts";
// The refusal policy, one row per ceremony step, and the runner that reads it, exported so a test can drive the runner with stub parts;
// and the hash it records a source address under, so a test can find that address's failures.
export {
  REFUSAL_POLICY,
  hashSourceIp,
  refusalRunner,
  type RefusalPolicyRow,
  type RefusalRunnerParts,
  type StepWork,
  type Trail,
} from "../refusal-policy.ts";
// Every ceremony, and the refusal a step's work throws, for a test of the runner to name and throw.
export { CEREMONIES, CeremonyRefusal } from "../refusal.ts";
