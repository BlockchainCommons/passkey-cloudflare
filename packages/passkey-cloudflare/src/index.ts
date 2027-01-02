// Identity layer
export {
  IdentityRecord,
  MAX_SESSION_LIFETIME_MS,
  REBIND_LINK_LIFETIME_MS,
  SESSION_LIFETIME_MS,
  STEP_UP_WINDOW_MS,
  type Principal,
  type RecordCause,
  type RecordSummary,
  type SessionCause,
  type SessionSummary,
} from "./identity/record.ts";
export { isRecordId, RECOVERY_CODE_COUNT, type RecordId } from "./identity/secrets.ts";
export { CredentialIndex } from "./identity/credential-index.ts";
export { CEREMONY_POLICY, type RelyingParty } from "./identity/webauthn.ts";
export { coseKeyToJwk, type CredentialJwk, type CredentialPublicKey } from "./cose-key.ts";

// Application-tier building blocks
export { ChallengeStore, CHALLENGE_LIFETIME_MS } from "./app-tier/challenges.ts";
export { MemberNameRegistry } from "./app-tier/member-names.ts";
export {
  CAPITAL_NUDGE_MESSAGE,
  MEMBER_NAME_RULES,
  isValidMemberName,
  memberNameKey,
  needsCapitalNudge,
} from "./member-name-rules.ts";
export { CredentialLabels, parseLabel } from "./app-tier/labels.ts";
export { RateLimiter, DEFAULT_RATE_LIMITS, type Limit, type RateLimits } from "./app-tier/rate-limit.ts";
export { CeremonyFailures } from "./app-tier/ceremony-failures.ts";
export {
  OperatorLog,
  type AppPrefixed,
  type BuiltInOperatorAction,
  type OperatorActionName,
  type OperatorLogBy,
  type OperatorLogEntry,
  type OperatorTarget,
  type OperatorTargetKind,
} from "./app-tier/operator-log.ts";
export {
  createOperators,
  OperatorActionRefused,
  type AppName,
  refuseAction,
  type IssuedRebindLink,
  type ListedMember,
  type LoggedOperatorAction,
  type MemberActed,
  type MemberView,
  type OperatorOutcome,
  type OperatorRecordRefusal,
  type OperatorRefusal,
  type OperatorRoles,
  type Operators,
  type OperatorsConfig,
  type RebindIssuer,
  type RecordRole,
  type Targeted,
  type UnloggedOperatorRead,
} from "./app-tier/operators.ts";
export type { RebindLinkRefusal } from "./app-tier/operator-access.ts";
export type { CeremonyFailure } from "./failures.ts";
export { REFUSAL_BODY, REFUSAL_STATUS, type Ceremony } from "./refusal.ts";
export {
  SESSION_COOKIE,
  clearedSessionCookie,
  sessionTransport,
  sessionValueFrom,
  type SessionTransport,
} from "./http.ts";

// The Durable Objects an application binds
export { PASSKEY_DURABLE_OBJECTS, type PasskeyBindings } from "./durable-objects.ts";

// Ceremonies
export {
  createPasskeys,
  MAX_APPROVAL_DIGEST_BYTES,
  MIN_APPROVAL_DIGEST_BYTES,
  PasskeyError,
  type Approval,
  type CeremonyOutcome,
  type CredentialListing,
  type PasskeyConfig,
  type PasskeyErrorCode,
  type Passkeys,
  type RequestContext,
  type RevocationEvent,
  type RevokedPasskey,
} from "./passkeys.ts";
