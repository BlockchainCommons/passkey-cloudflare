# The library owns the operator pipeline; the application decides who is an operator

The server half of the operator layer is part of the library's application tier: the pipeline every operator action runs through (operator role, step-up, log entry, then the action), the `OperatorRoles` interface, the operator log Durable Object, and the six built-in actions on top of the pipeline. An application runs its own operator actions through the same pipeline, under action and target names that carry its prefix. Each application still decides who is an operator, by supplying its own `OperatorRoles` provider, and keeps its own routes and operator pane.

The ordering is the part every application would otherwise get wrong: an entry written after the action, a read with no step-up, or an action logged against the wrong target leaves the operator log unable to say what was done. This is the reasoning [ADR 0003](0003-library-owns-grants-app-owns-roles.md) gives for grants: the library carries the mechanism that is easy to get wrong, and the application keeps the role.

An application answers two questions about the role: whether the caller holds it, and whether a given record does, whoever is asking. They are separate because "no" means opposite things: for the caller it refuses, and for the record acted on it lets the action go ahead. With one question, an application that knew only its caller's role would answer "no" about everyone else, and hand out the role without an error. So the second answer may also be "cannot tell".

Making a rebind link and removing a member are refused for an operator's record, the caller's own included, and also when the application cannot tell whether the record is an operator's. Whoever uses a rebind link is signed in as that member, so one operator could otherwise act as another, under the other's name in the log; and a removal cannot be undone. An operator is taken off the role first. Suspending and resuming an operator are allowed, because suspending is how a deployment stops an operator whose passkey was stolen. The library states which of its actions refuse in one place (`OPERATOR_RECORDS` in `operators.ts`), and those actions read it there.

Which reads may skip the entry follows [ADR 0010](0010-what-an-operator-sees.md): an action declares itself a tier-0 read or the operator log read in its definition, and every other action is logged.

## Considered Options

- **Keep the layer in the demo, and make the demo a package with stable exports.** Rejected: the demo's internals would become API, and an application built without the demo would get nothing.
- **A note naming the demo modules an application may rely on, with a supported surface after 0.1.0.** Rejected: the pipeline would become a convention that drifts from one application to the next, and the API question would move to a time when changing it costs more.
- **One question, whether a record holds the role, for the caller and the target alike.** Rejected: an application that answers only for its signed-in caller is wrong about every other record, and nothing shows it.
- **Let an operator make a rebind link for another operator.** Rejected: whoever holds the link becomes that operator, so the log could no longer say which operator acted.

## Consequences

- A locked-out operator is recovered by taking them off the role first, then making the link as for any member, and giving the role back once they are in. An application can instead use a declared name that it allows operator records ([ADR 0016](0016-an-app-may-issue-a-rebind-link-under-a-declared-name.md)).
- Operator log entries name what was acted on as a target of a kind and an id, and the member it concerns where there is one, so an application's action on its own data still shows in that member's history.
- The entry is written and the action run at one point in the pipeline, so a signed operator approval over the entry can be added there once, for application actions too.
- The `Passkeys` interface carries no operator action. `createPasskeys` keeps the operator actions, the operator log's binding and its storage prefix in a lookup private to the library, so the library offers them only through `createOperators`, and an application gives it no log. The helpers that open each Durable Object store under a storage prefix are exported only for tests, from `passkey-cloudflare/testing/stores`, not from the package root. Application code that holds the bindings can still reach the objects directly, since the Durable Object classes stay exported and `idFromName` gives a stub, and the operator log records only what goes through `createOperators`.
- One action runs without an operator: an application may issue a rebind link under a name it declares, logged before the link is made ([ADR 0016](0016-an-app-may-issue-a-rebind-link-under-a-declared-name.md)).
- The pipeline carries no fan-out cap. An application action that summarises many members or items prefers an answer one Durable Object can give, or caps how many objects one request reaches and says so when it was cut short.
