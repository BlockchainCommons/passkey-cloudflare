/** A refusal that is not a ceremony refusal, and may say why. */
export type PasskeyErrorCode =
  | "not-logged-in"
  | "step-up-required"
  | "not-found"
  | "last-credential"
  | "member-name-unavailable";

// Loaded in Node through `passkey-cloudflare/testing`, so the field is
// declared rather than a constructor parameter property, which Node cannot strip.
export class PasskeyError extends Error {
  readonly code: PasskeyErrorCode;

  constructor(code: PasskeyErrorCode) {
    super(code);
    this.code = code;
  }
}
