// Test-only tooling, Workers only: each helper opens a Durable Object store under a storage prefix,
// so a test can read or edit what the library wrote. An application reaches the operator actions
// through `createOperators`, never through these. Kept apart from `./index.ts`, which must load in Node.
export { identityRecords } from "../identity/record.ts";
export { credentialIndex } from "../identity/credential-index.ts";
export { memberNameRegistry } from "../app-tier/member-names.ts";
export { credentialLabels } from "../app-tier/labels.ts";
export { challengeStores } from "../app-tier/challenges.ts";
export { rateLimiters } from "../app-tier/rate-limit.ts";
export { ceremonyFailures } from "../app-tier/ceremony-failures.ts";
export { operatorLog } from "../app-tier/operator-log.ts";
export { prefixedInstance, prefixedName } from "../storage-prefix.ts";
