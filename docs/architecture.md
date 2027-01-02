# Architecture: how the library meets the passkey identity gist

This library implements the part of [Passkey identity with delegated agents](https://gist.github.com/ChristopherA/dfb0f82a1223a95fa199837142e0f989) ("the gist") that concerns people: identity records, passkeys, sessions, step-up, recovery and refusals. The part that concerns agents is not built. The gist describes the architecture for any language and platform. This page says where its requirements live in this code, which test checks each one, where the library does something different, and what your application has to do itself.

Paths that start with `src/` are in `packages/passkey-cloudflare/`, and paths that start with `test/` or `e2e/` are in `apps/demo/`. Numbers in parentheses, such as (4.3), are sections of the gist. Terms are defined in [`CONTEXT.md`](../CONTEXT.md). What each binding can prove is in [`security-model.md`](security-model.md).

## Where the library departs from the gist

| The gist | This library | Why, or what follows |
|---|---|---|
| Bans belong to the application, and the identity layer must not know of them (3.1). A banned person can still log in, and is then refused. | The identity record holds suspension and removal. A suspended or removed person cannot log in, and their sessions stop working. | The record checks standing in the same call that checks the session, so it takes effect on the next request. An application that wants the gist's behavior keeps its own list and checks it after `authenticate`. |
| Recovery leaves no partial state after an error or a crash (4.3). | The code, the passkey and the session commit together. The credential index and the label are separate objects, so an entry in either can be left over. Neither can log anyone in. | Each record is its own Durable Object, and no transaction spans two. See [Recovery](#recovery). |
| Recovery is bounded per account (4.3). | Each record allows five attempts an hour from each source address, not five in total. | A total would let anyone who knows a member name use up its attempts and lock the member out. A code holds 128 random bits, so guessing is impractical with or without the limit. |
| The anonymous ceremony surface is limited per source and globally (4.3). | Completing a ceremony counts against both limits. Asking for a ceremony's options, or whether a name is free, counts only per source. | A flood of options requests from many addresses is not capped by the library. |
| A credential listing exposes bookkeeping and no key material (4.1). | The listing adds sync state, a security-key hint and each passkey's public key. Only the record's own sessions can read it. | An application may need the public key, for example to register the passkey as an SSH signing key. It is not a secret, and the private key never reaches the server. |
| The application keeps the list of a person's sessions (4.4). | The identity record keeps it, with each session's browser and a hash of its token. | The session rows already live there, and a second copy could disagree with them. |
| The person is prompted for another passkey after registration and recovery, and to revoke a lost one after recovery (4.3). | The demo suggests another passkey in Settings while every passkey is device-bound. After a recovery it opens Settings and prompts for new recovery codes. It never suggests revoking the lost passkey. | The library returns what these prompts need, and showing them is the application's work. |

The library also adds things the gist does not ask for: an approval ceremony that signs an application's payload, rebinding through a link, an operator role with a log, and a measured floor under the time a refusal takes. Agents, when they are built, will be held to a grant as well as to their controller's standing ([ADR 0002](adr/0002-agents-are-confined-to-a-grant.md)).

## Layers and storage

The library deploys inside each application's own Worker ([ADR 0001](adr/0001-identity-is-per-app.md)). `createPasskeys` (`src/passkeys.ts`) runs every ceremony. It composes two layers, which follow the gist's tier separation (3.1) except for suspension and removal:

- The **identity layer** (`src/identity/`) answers which principal is presenting. It stores no member name and no label. It does store each passkey's public key and flags, and each session's browser.
- The **application tier** (`src/app-tier/`) holds names, labels, challenges, limits and logs. The library supplies it as building blocks, so that each application does not rebuild them. Roles stay with the application itself ([ADR 0003](adr/0003-library-owns-grants-app-owns-roles.md)).

State is kept in eight Durable Object classes, listed in `src/durable-objects.ts`:

| Binding | Layer | Instances | Holds |
|---|---|---|---|
| `IDENTITY_RECORDS` | identity | one per record | The record, its credentials, sessions, recovery-code and rebind-token hashes, suspension and removal, recent recovery attempts, and the refusals that resolved to it |
| `CREDENTIAL_INDEX` | identity | one | Which record each credential id belongs to, and the relying party ID (the domain) the credentials were made for |
| `CHALLENGES` | application | sixteen | Pending challenges, by hash |
| `MEMBER_NAMES` | application | one | Which record each member name belongs to, with history |
| `CREDENTIAL_LABELS` | application | one per record | The short name given to each passkey, including retired ones |
| `RATE_LIMITS` | application | one per bucket | Recent hits |
| `CEREMONY_FAILURES` | application | one | Refusals that resolved to no record |
| `OPERATOR_LOG` | application | one | Operator actions, and rebind links the application issued |

## Requirements and where they live

These tables cover the gist's main requirements. Where no test is named, the property holds by the shape of the code.

### Data model (4.1)

| Requirement | Where | Test |
|---|---|---|
| The record outlives any credential, and its id never changes | `newRecordId` in `src/identity/secrets.ts`; `recover` and `rebind` in `src/identity/record.ts` | `test/recovery.test.ts`, "binds a new passkey to the existing record and logs the person in" |
| Names are an application binding | `src/app-tier/member-names.ts` | `test/invariants.test.ts`, "no label reaches the identity layer", which checks the name too |
| A name's history is kept | `name_history` in `src/app-tier/member-names.ts` | none |
| Authenticator flags are kept from registration and the latest use | `registration_flags` and `last_flags` in `src/identity/record.ts` | `test/credentials.test.ts`, "are listed with label, dates, password manager, sync status and public key" |
| Secrets come from a secure generator at a stated entropy | `src/identity/secrets.ts`: 256 bits for session and rebind tokens, 128 for recovery codes | `test/invariants.test.ts`, "no secret from a weak generator" |
| Secrets are stored hashed | `src/identity/secrets.ts` | `test/invariants.test.ts`, "no plaintext secret in durable state" |
| No password credential exists | `src/passkeys.ts` offers none | `test/invariants.test.ts`, "no password credential type exists" |

User verification is requested and recorded, and no ceremony requires it. Each session records whether the login that started it was user-verified, and whether its latest step-up was (`test/user-verified.test.ts`). For an individual login, that can be answered only while its session lives.

### Challenges (4.2)

Each challenge is 32 random bytes, lasts five minutes, and is stored as a hash with its purpose and what it was issued for (`src/app-tier/challenges.ts`). Consuming one deletes it whatever the outcome.

- `test/invariants.test.ts`, "no cross-purpose challenge", presents challenges to ceremonies they were not issued for.
- `test/refusals.test.ts`, "answers a challenge that has expired, though not one a moment younger", covers expiry.

An approval's challenge is not random: see [Approvals](#approvals).

### Ceremonies (4.3)

| Requirement | Where | Test |
|---|---|---|
| Registration creates a new record, a passkey, recovery codes and a session together | `createPerson` in `src/identity/record.ts` | `test/registration.test.ts`, "creates a record, a passkey and a session in one step" and "shows eight distinct recovery codes once" |
| Registration states every property login depends on | `CEREMONY_POLICY` in `src/identity/webauthn.ts` | `test/invariants.test.ts`, "no login-critical property left to defaults" |
| A session starts only from a proof in the same operation | `completeLogin`, `createPerson`, `recover` and `rebind` in `src/identity/record.ts` | `test/invariants.test.ts`, "no session without a proof in the same operation" |
| The sign counter is enforced only for passkeys that cannot sync | `acceptAssertion` in `src/identity/record.ts` | `test/refusals.test.ts`, "repeats or lowers the sign counter of a device-bound passkey" and "may fall for synced (backup-eligible) passkeys" |
| Enrolment needs a live session and starts no new one | `addCredential` in `src/identity/record.ts`, which adds no session | `test/credentials.test.ts`, "is required before adding a passkey" |
| The last passkey cannot be revoked ([ADR 0013](adr/0013-an-identity-record-never-holds-zero-credentials.md)) | `revokeCredential` in `src/identity/record.ts` | `test/invariants.test.ts`, "no record with zero credentials" |
| Labels select and ids execute; a dead label is never reused | `revokeCredential` in `src/passkeys.ts`; `src/app-tier/labels.ts` | `test/credentials.test.ts`, "never reissue a revoked passkey's label, when adding a passkey or when recovering" |
| The recovery code and the new passkey arrive in one call, and the code works once | `recover` in `src/passkeys.ts` | `test/recovery.test.ts`, "accepts each code only once" |
| Recovery attempts are limited on each record | `checkRecoveryAttempt` in `src/identity/record.ts` | `test/recovery.test.ts`, "allows five attempts per hour from one source for a record" and "from one source does not throttle the record for another source" |
| Completed anonymous ceremonies are limited per source and globally | `src/app-tier/rate-limit.ts` | `test/refusals.test.ts`, "rate limits" |
| Every refused ceremony looks the same, and its cause is kept inside | `src/refusal-policy.ts` | `test/invariants.test.ts`, "no distinguishable ceremony failure" |
| High-impact actions need a recent ceremony | `gate` in `src/identity/record.ts` | `test/credentials.test.ts`, "lasts ten minutes" |

### Sessions (4.4)

| Requirement | Where | Test |
|---|---|---|
| Every request checks the session against its record, and nothing is cached | `authenticate` in `src/identity/record.ts` | `test/invariants.test.ts`, "no cached authorization" |
| Ending a session closes its live connections in the same request | `onRevoke` in `src/passkeys.ts` tells the application, which closes them | `test/sessions.test.ts`, "fires within the same request for logout and logout everywhere"; `test/operator.test.ts` for suspension and removal |
| Sessions expire: after seven days by default, thirty at most, never extended | `sessionLifetimeMs` in `src/passkeys.ts`, checked by `gate` in `src/identity/record.ts` | `test/sessions.test.ts`, "last seven days from login, however active the person is" |
| The cookie is `Secure`, `HttpOnly` and `SameSite=Lax` | `sessionCookie` in `src/http.ts`, with the `__Host-` prefix | `test/sessions.test.ts`, "the cookie is __Host-session, Secure, HttpOnly and SameSite=Lax" |
| Clients that are not browsers can send a bearer header | `sessionValueFrom` in `src/http.ts` | `test/sessions.test.ts`, "can be presented as a bearer header" |
| State-changing actions are not reachable by GET, and `Origin` is checked | The application; in the demo, `route` in `apps/demo/src/app.ts` | `test/origin.test.ts` |

The demo has no live connections yet, so the tests show that the hook is called and not that a connection closes. A few reads do housekeeping, such as deleting expired sessions.

### Agents (4.5)

Not built. The record schema has a kind for agents, and nothing creates one. Three decisions are recorded: an agent is confined to a grant ([ADR 0002](adr/0002-agents-are-confined-to-a-grant.md)), the library stores grants while the application names what they cover ([ADR 0003](adr/0003-library-owns-grants-app-owns-roles.md)), and an agent's controller is the person whose session created it, for good ([ADR 0014](adr/0014-an-agents-controller-is-a-person-fixed-at-creation.md)). How an agent authenticates, when its credential expires, and how its controller suspends it are still open.

## The practices in more depth

### Identity apart from permission

`authenticate` returns a record id, a kind and a session id, and nothing about what that principal may do. In the demo, a missing session is a 401 and a missing role is a 403, and who is an operator is read from the application's own configuration. Suspension and removal are the exception. They end the principal's sessions at once, and a later login is refused like any other failure, so the person is not told why.

### Plural passkeys, each with a label

Every passkey gets a label of three [Bytewords](https://developer.blockchaincommons.com/bytewords/), such as `able-acid-also`, and the password manager shows it beside the member name. Revoking by label names the entry that is now dead, and the browser module tells the password manager so where the browser supports that signal. The label is bound before the record commits the passkey, and if it cannot be bound the ceremony is refused (`src/credential-binding.ts`, `test/label-bind.test.ts`). A passkey the record holds is therefore listed under the label its manager saved.

### A new user handle for every passkey

The WebAuthn user handle is 32 random bytes each time and is never stored ([ADR 0009](adr/0009-a-fresh-user-handle-for-every-passkey.md)). One manager can then hold several of a person's passkeys without one replacing another, and the handle cannot link them. The cost is that the browser signals addressed by user handle cannot be used. Excluding passkeys a device already holds still works, because that list is made of credential ids.

### Recovery

Recovery takes two requests. The first takes a member name and returns a challenge for the new passkey. It returns one whether or not anyone holds the name, and stores nothing on the record. For a name someone holds, the passkey's suggested name uses the spelling they registered, so `jose` can come back as `José`. That a name is taken is public already, because registration has to say so.

The second request carries the name, the code and the new passkey together. The library checks the code before it verifies the passkey, so a wrong code binds nothing. It then indexes the credential id, binds the label, and asks the record to commit. The record marks the code used, adds the passkey and starts the session in one transaction.

If a later step refuses or throws, the index entry is removed and the code is still unused. The label stays bound, names no passkey and is never reused. An undo that itself fails is logged and left. If the Worker stops between the index and the record, the index keeps an id that no record holds, and that id cannot log in. No test stops a Worker at that point.

There is no password, email or SMS path. Codes are shown once and stored as hashes of the decoded secret, so a code can be typed as its `ur:seed` text with or without the prefix, as Bytewords, or as its 12 BIP39 words. Changing how long a secret is, or what is hashed, makes every code already issued useless unless the library goes on accepting the old form too.

### One refusal for every failure

A ceremony refused for its passkey, its code or its link, for a throttle, or for the server's own error gets one response: the same status, headers and body, no sooner than a floor measured on a deployed Worker ([ADR 0007](adr/0007-server-failures-get-the-uniform-refusal.md)). A small share of refusals take longer than the floor, and [`refusal-floor.md`](refusal-floor.md) gives the figures. A session that is missing, expired or not stepped up is told so instead.

The ceremony failure log keeps the ceremony, the cause, the time and a hash of the source address, on the record once one is known. Requests for options that a throttle refuses are not logged, because a flood would turn each one into a write.

### Step-up

A step-up is a fresh passkey check on a live session, and it lasts ten minutes on that session only. Adding or revoking a passkey, replacing recovery codes, ending other sessions, and everything an operator does or reads need one. Logging out everywhere does not, because it ends the caller's session too.

### Approvals

In an approval, a signed-in person's passkey signs a payload the application chooses. The challenge is the application's digest of the payload, byte for byte, so the result is a signature that anyone holding the passkey's public key can check without the library. The library holds the digest's hash until it is used or expires, and keeps nothing of the payload. An approval opens no step-up window ([ADR 0012](adr/0012-an-approval-signs-the-apps-digest.md), `test/approval.test.ts`).

### Operators and rebinding

Who is an operator is the application's decision. What an operator does runs through one pipeline in the library, which checks the role and the step-up, finds what is acted on, writes a log entry, and only then acts ([ADR 0011](adr/0011-library-owns-the-operator-pipeline.md), `test/operator-pipeline.test.ts`). Two reads write no entry: the list of member names and the log itself. Operators see a member's state and counts one member at a time, and never device detail ([ADR 0010](adr/0010-what-an-operator-sees.md)). This limits what the application shows an operator. Someone who runs a deployment can still read its storage.

The application answers two questions about the role: whether the caller holds it, and whether a given record does, whoever is asking. The second may be "cannot tell". A rebind link and a removal are refused for an operator's record, and when the application cannot tell; suspending and resuming an operator are not. The one exception is a link issued under a declared name that the application allows operator records, described [below](#recovering-a-member-without-an-operator).

A rebind link lets a person who has lost everything bind a new passkey to the same record. It works once and lasts 24 hours. Using one ends the member's other links, and suspending or resuming the member ends them all. None is made for a suspended or removed member ([ADR 0017](adr/0017-a-suspension-or-a-use-ends-a-members-rebind-links.md), `test/rebind-link-ends.test.ts`).

## What an application has to do

The README's [Deploying](../README.md#deploying) section covers setup: the relying party ID, the source address, the refusal floor and the first operator. The rest is in your code.

**Check the `Origin` header.** The library checks the origin inside each WebAuthn response. It does not check the request's `Origin` header on routes such as logout or revoke. The demo does, on every state-changing route, and lets a request that carries only a bearer header skip it on routes that act on the caller's own session.

**Offer to end other sessions after a loss.** Revoking a passkey does not end the sessions it started, and recovery does not end the sessions that already exist. Someone who has lost a device needs to log out everywhere else as well.

**Check the kind of principal.** `authenticate` returns `kind`, which is always `"person"` today. An application that means to admit only people should test for it now, so that it does not treat an agent as a person once agents exist. The demo does not check it yet.

**Treat the record id as local.** It is a random UUID that means something only inside one deployment. The same person in another application, or in a fresh deployment of the same one, has another id. Refer to it in the application's own data, and do not publish it as the person's identity elsewhere.

**Close live connections in `onRevoke`.** It is called when sessions end by logout, suspension or removal. It is not called when a session expires, so a long-lived connection has to watch the session's `expiresAt`, which `sessions` returns.

### Recovering a member without an operator

A host that has checked a locked-out customer against its own records can issue a rebind link with no operator signed in. It declares a name for that way of checking people, such as `acme:billing-support`, when it builds `createOperators`, and calls `issueRebindLink` from a route of its own, guarded by a secret that each deployment has to itself. The log entry is written under that name before the link is made ([ADR 0016](adr/0016-an-app-may-issue-a-rebind-link-under-a-declared-name.md)).

- The library cannot see how the person was checked. Whoever holds the route's secret can take over members' accounts.
- A link for an operator's own record is refused unless the application allows that name to issue one (`operatorRecords: true`). Under a name not allowed them, a link for any record is also refused when the application's roles answer that they cannot tell whether it is an operator's. Nobody is signed in on this route, so roles that know only the caller's role must answer that.
- A locked-out operator is recovered in one of two ways: take them off the operator role, then issue the link as for any member; or use a name allowed operator records. A host that has to recover a deployment's only operator, and cannot change who holds the role, must allow one.
- The link has to reach the person through a contact the host has verified. A deployment that knows people only by their passkeys holds no such contact unless the application keeps one.
- A suspended or removed member is refused a link, with a reason that says which. An operator has to resume a suspended member first: no declared name can.
- To end a link sent to the wrong place, have an operator suspend the member and then resume them. That also signs them out everywhere. Making a new link leaves the old one working.
- Members will be able to read the declared names in the log entries on their own record, once that is built.

### Setting up the first operator from a script

A deployment made by a script has no operator, because no record exists yet. One way to give it one, which nobody has built here, is a setup token:

1. The script creates a token at deploy time, with a lifetime.
2. The application asks for the token before it calls `registrationOptions`, and again with the request that completes the registration.
3. When `register` returns the new record id, the application consumes the token and gives that record the operator role in one step, so that a second person holding the same token gets no role.

Roles belong to the application, so this needs nothing from the library. The demo lists its operators in a secret instead.

## Evidence

This table says how far each claim has been checked:

- **Executed:** a test in this repository asserts it, against the demo Worker in the Workers runtime with a software authenticator, or in Chromium with a virtual one.
- **Construction:** it holds by the shape of the code, and was checked by reading.
- **Vectors:** it is checked against published or independently generated test vectors.
- **Measured** and **by hand:** it was timed on a deployed measurement Worker, or tried by a person with real devices.
- **None:** nothing checks it.

| Claim | Evidence |
|---|---|
| No member name or label is stored in the identity layer | executed |
| Several passkeys; the last one is not revocable | executed |
| A label selects and an id executes | construction, and executed |
| A new user handle every time, never stored | construction; that the handles differ is executed |
| Registration states what login depends on | executed |
| Single-use, expiring challenges tagged with a purpose | executed |
| Wrong origin, wrong relying party and framed ceremonies are refused | executed |
| A device refuses a second passkey for the same record | by hand: iCloud Keychain, Google Password Manager, YubiKey 5; no third-party manager |
| Refused ceremonies match in status, headers and body | executed |
| Refused ceremonies match in time | measured; a small share exceed the floor |
| The cause of each refused ceremony is kept | executed |
| `Origin` checked on state-changing requests (demo) | executed |
| Step-up before high-impact actions | executed |
| Sessions expire, are checked on every request, and are never cached | executed |
| The application is told when sessions end | executed; no live connection exists to close |
| Secrets hashed at rest, none in plain text | executed, over every row of every object |
| Secret generation at a stated entropy | construction |
| The code, passkey and session commit together at recovery | construction; that a refused recovery leaves the code unused is executed |
| Recovery when the Worker stops partway | construction; no fault was injected |
| The sign counter binds only passkeys that cannot sync | executed |
| Rate limits | executed |
| An operator action is logged before it runs | executed |
| A rebind link works once, for 24 hours | executed |
| A suspension, a resume or the use of another link ends a rebind link | executed |
| A rebind link is refused for a suspended or removed member | executed |
| A rebind link and a removal are refused for an operator's record, or when the application cannot tell; a name allowed operator records still issues a link | executed |
| An approval is a signature over the application's digest | executed, and vectors for its SSH form |
| Recovery-code text, labels and the library's own encoders | vectors |
| The WebAuthn parser's own CBOR and base64url | none directly; the ceremonies exercise them |
| Agents, controllers and grants | none; not built |
| Behavior under load | none |

Which browsers and passkey providers have been tried is in the README, under [What Has Been Tested](../README.md#what-has-been-tested).
