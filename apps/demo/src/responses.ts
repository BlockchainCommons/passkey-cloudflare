// The JSON the demo's routes answer with, where a caller reads it. The routes
// check their answers against these types, and the demo client returns
// them, so the browser code and the tests read the server's own shapes. No
// Workers APIs: the browser code compiles this file under the DOM lib.

/** Who is signed in, from `/me`. */
export interface Me {
  recordId: string;
  memberName: string | null;
  operator: boolean;
}

/** Fresh recovery codes, each with its two word forms, and when they were issued. */
export interface IssuedCodes {
  recoveryCodes: string[];
  /** Each code's secret as 12 BIP39 words. */
  recoveryCodeBip39: string[];
  /** Each code's UR body in standard Bytewords. */
  recoveryCodeWords: string[];
  issuedAt: number;
}

/** A registration: the new record and its first recovery codes. */
export interface Registered extends IssuedCodes {
  recordId: string;
}

/** A recovery: the record recovered and how many unused codes it has left. */
export interface Recovered {
  recordId: string;
  codesLeft: number;
}

/** A passkey as its owner's settings list it. */
export interface PasskeyListing {
  /** The credential's ID, base64url, as `Approved.credentialId` gives it; an approval's `credentialIds` takes it. */
  credentialId: string;
  label: string;
  createdAt: number;
  lastUsedAt: number | null;
  /** The name of what holds the passkey, or null when it is not known. */
  provider: string | null;
  /** Whether it is on a security key, as the client reported at registration: for display only. */
  securityKey: boolean;
  backupEligible: boolean;
  backedUp: boolean;
  /**
   * The passkey's public key as its authenticator gave it: the COSE_Key,
   * base64url, and its COSE algorithm (the library's `CredentialPublicKey`).
   */
  publicKey: { cose: string; algorithm: number };
}

/** A session as its owner's settings list it. */
export interface SessionListing {
  id: string;
  createdAt: number;
  expiresAt: number;
  userAgent: string;
  current: boolean;
  /** Whether the passkey ceremony that started the session was user-verified. */
  userVerified: boolean;
  /** Whether the session's latest step-up was user-verified, or null if it has none. */
  stepUpUserVerified: boolean | null;
}

/** A revoked passkey's entry, which its password manager still shows. */
export interface Revoked {
  passkeyName: string;
  provider: string | null;
  securityKey: boolean;
  credentialId: string;
  rpId: string;
}

/** One operator action, as the operator log keeps it: who or what acted, what it acted on, and the member it concerns where there is one. */
export interface OperatorLogEntry {
  /** An operator's record id, or a name the app declared for issuing rebind links without an operator. */
  by: { kind: "operator"; recordId: string } | { kind: "app"; name: string };
  /** One of the library's actions, or an app's own, carrying its prefix and a colon. */
  action: "lookup" | "create-rebind-link" | "suspend" | "resume" | "remove" | "allow-name" | `${string}:${string}`;
  target: { kind: "record" | `${string}:${string}`; id: string };
  recordId?: string;
  at: number;
}

/** A record's state and counts, as an operator sees them. */
export interface MemberSummary {
  createdAt: number;
  suspendedAt: number | null;
  removedAt: number | null;
  passkeys: number;
  sessions: number;
  recoveryCodesLeft: number;
  rebindLinkOutstanding: boolean;
}

/** What an operator sees of a member: the record's summary and the log entries that target it. */
export interface MemberView {
  recordId: string;
  summary: MemberSummary;
  entries: OperatorLogEntry[];
  /** Whether the name the operator gave was retired with its member, where the answer says. */
  retired?: boolean;
}

/** One member in an operator's list of every member: the name, its record, and whether the name is retired. */
export interface ListedMember {
  memberName: string;
  recordId: string;
  /** Whether the name was retired with its member. */
  retired: boolean;
}

/** An operator action's answer: the member as it now stands, and a rebind link where the action made one. */
export interface OperatorActed {
  member: MemberView;
  link?: string;
}

/**
 * A completed approval of the text the demo showed: the passkey's assertion
 * over the SHA-256 of that text (the library's `Approval`).
 */
export interface Approved {
  credentialId: string;
  publicKey: { cose: string; algorithm: number };
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
  userVerified: boolean;
  backupEligible: boolean;
  backedUp: boolean;
}
