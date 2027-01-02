# Passkey identity for collaborative apps

A passkey identity library for collaborative web applications, and a shared card canvas that demonstrates it. The identity layer answers only which principal is presenting; each application decides what that principal may do.

## Identity

**Principal**:
The authenticated subject of a request: either a person or an agent.
_Avoid_: principle, user (when the subject may be an agent)

**Person**:
A principal that is a natural person and proves itself with passkeys. Every agent's controller is a person ([ADR 0014](docs/adr/0014-an-agents-controller-is-a-person-fixed-at-creation.md)).
_Avoid_: human, user; member (in the identity layer)

**Member**:
A person as the application knows them: the holder of a member name, whose state, counts and history an operator sees. The app-tier word for a person; the identity layer says person.
_Avoid_: user, account

**Member name**:
The name a person chooses at registration, unique ignoring case and accents (José and jose are the same name), shown to others and used to find their identity record during recovery. It belongs to the app, not to the identity layer, and never changes once registered ([ADR 0015](docs/adr/0015-the-member-name-belongs-to-the-app-tier-and-never-changes.md)).
_Avoid_: handle, username, display name

**Retired name**:
A member name whose member has been removed. Nobody can register it again unless an operator allows it. A name freed by a registration that never completed was never a member's, so it is not retired.

**Identity record**:
The durable identity of one principal, which survives the loss of any single credential. Every grant and attribution refers to it.
_Avoid_: account, user, profile

**Credential**:
One passkey bound to one identity record. A person's record holds one or more and never zero ([ADR 0013](docs/adr/0013-an-identity-record-never-holds-zero-credentials.md)).
_Avoid_: device, key (for passkeys)

**Recovery code**:
A single-use deferred credential, shown once, that rebinds a new passkey to an existing identity record.

**Ceremony**:
One WebAuthn exchange (registration, login, enrolment, step-up, approval, recovery or rebind) proving control of a credential.

**Approval**:
A ceremony in which a person's credential signs a digest the app chose, approving that one payload. It grants the session nothing more ([ADR 0012](docs/adr/0012-an-approval-signs-the-apps-digest.md)).
_Avoid_: sign-off, signature request

**Session**:
A bearer token proving a principal for a bounded time.

**Operator**:
Whoever runs a deployment. Can list every member name without a log entry, look up a member's state and counts one member at a time, rebind a new passkey to an identity record after verifying the person out of band, suspend a principal, which ends their rebind links ([ADR 0017](docs/adr/0017-a-suspension-or-a-use-ends-a-members-rebind-links.md)), and remove a member for good, retiring their member name, with every lookup and action logged. An application may also issue a rebind link with no operator, under a name it declares ([ADR 0016](docs/adr/0016-an-app-may-issue-a-rebind-link-under-a-declared-name.md)). While a member is an operator, or the application cannot tell whether they are, they cannot be removed and no operator can make a rebind link for them; an operator can still suspend them. A locked-out operator is taken off the role first, or recovered under a declared name the application allows operators. Device detail is never shown to an operator ([ADR 0010](docs/adr/0010-what-an-operator-sees.md)). An application role, unknown to the identity layer.
_Avoid_: admin, moderator, staff

**Operator log**:
The record of every member lookup and action an operator asks for (listing member names is not logged), written before it is carried out, so nothing is done without an entry. It also records each rebind link the application issues with no operator. An entry names who or what acted (an operator, or a name the application declared), what was acted on and, where there is one, the member it concerns, so an application's action on its own data still shows in that member's history. An entry says what was asked and passed the checks; a failure after it can leave the action undone.
_Avoid_: audit log (when meaning a record of effects)

## Delegation

**Agent**:
A principal that acts on behalf of a person, such as a service or an LLM, with its own identity record and never holding the person's passkeys.
_Avoid_: entity, bot, delegate

**Controller**:
The person an agent derives its authority from. Fixed when the agent is created and never changed ([ADR 0014](docs/adr/0014-an-agents-controller-is-a-person-fixed-at-creation.md)).
_Avoid_: owner (reserved for canvases), principal (when meaning the person behind an agent)

**Capability**:
One named kind of action on an application's resource that can be granted separately, such as organize, edit or export on a canvas. The application names its capabilities and resources ([ADR 0003](docs/adr/0003-library-owns-grants-app-owns-roles.md)).
_Avoid_: permission, scope

**Grant**:
The capabilities a controller gives one of their agents on specific resources, such as canvases. An agent may act only within its grant and within its controller's current role.
_Avoid_: delegation (for the thing given), token

## Canvas

**Canvas**:
An unbounded shared surface of cards that several principals view and change together, seeing each other's changes live.
_Avoid_: board, document

**Card**:
A two-sided item on a canvas: markdown on one side, an image on the other.
_Avoid_: note, tile

**Owner**:
The canvas role that manages who may take part and can delete the canvas.

**Editor**:
The canvas role that creates, moves, edits and deletes cards.

**Viewer**:
The canvas role that sees the canvas and its live changes without changing anything.

**Invitation**:
A single-use, expiring link that admits whoever redeems it to one canvas in one role, after they log in or register.
_Avoid_: invite code, share link

## Records and logs

**Author**:
The person an action is attributed to. For an agent's action, the author is its controller.

**Actor**:
The principal that performed an action: the author themselves, or one of the author's agents.
_Avoid_: driver, source

**Canvas export**:
A signed snapshot of a canvas that can have cards elided before it is shared, and can be verified without the server.
_Avoid_: backup, dump

**Grant record**:
A signed statement that a controller gave an agent a grant, verifiable by a third party without the server. Evidence of the grant, not the grant itself.
_Avoid_: mint record, delegation certificate

**Activity log**:
The append-only, tamper-evident history of changes to one canvas, each entry naming its author and actor.
_Avoid_: audit log, history, event log

**Ceremony failure log**:
The append-only record of refused ceremonies and their causes, kept internally while the refusal seen from outside stays uniform.
_Avoid_: error log, auth log

**Uniform refusal**:
The one response every ceremony that does not succeed ends in, sent no sooner than the refusal floor, whether the cause was a bad credential, a throttle or the server's own failure. Only the ceremony failure log tells the causes apart.
_Avoid_: error, failure response

**Refusal policy**:
The throttles and checks a ceremony, options request or name check passes before its work runs, and which refusals are recorded, one row per step.
