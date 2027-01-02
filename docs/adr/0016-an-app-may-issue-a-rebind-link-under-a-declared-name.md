# An app may issue a rebind link without an operator, under a name it declares

An application may issue a rebind link for a member with no operator signed in, under a name it declares when it builds `createOperators`, such as `acme:billing-support`. An application that declares no names cannot issue one. The library writes an operator log entry under the declared name before it makes the link. It refuses a link for a member who is an operator, or when the application cannot tell whether they are one, unless the application allows operators for the declared name.

[ADR 0011](0011-library-owns-the-operator-pipeline.md) put every rebind behind the operator pipeline, so that none happens without an entry. Some applications have verified a locked-out member in another way and have no operator to sign in. A hosting service may have checked a customer against its own records, and should not have to keep an operator passkey on every deployment it hosts. An application may have confirmed an email address, or checked a signature from a key the member registered earlier. Without this call, their only route is to call the Durable Object directly, which leaves no entry.

**What the library cannot check.** Whoever uses a rebind link adds a passkey to the member's record and is signed in as that member. The library cannot see how the application verified the person. A mistake in that check, or a leak of the secret that protects the application's own route, lets someone take over a member's account. That is why the call is off until a name is declared.

**Why names are declared.** The operator log needs to say what issued the link, and there is no operator to name. A name declared at setup tells one way of verifying people from another. Because it is fixed at setup and not given on each call, a request cannot slip a typo or a member's personal data into the permanent log. It has the application's prefix, as the application's own operator actions do. The entry marks it as an application's name, so it cannot be mistaken for an operator.

**Why operators are refused by default.** A link for an operator's record hands over the operator role, and with it every member. A hosting service may still need to recover a deployment's only operator, so the application can allow it, one declared name at a time.

**Why "cannot tell" is refused.** On the application's own route nobody is signed in, so an application that works out the role from its signed-in caller has no answer about the member. Taking that for "not an operator" would issue the link that hands over the role. The application therefore says "cannot tell", and the library refuses with a reason of its own, `operator-unknown`, writes no entry and makes no link. Under a name allowed operators the answer would change nothing, so the question is not asked.

## Considered Options

- **Operators only.** Rejected: a hosting service would need a standing operator passkey on every deployment, or would bypass the log.
- **Decide after 0.1.0.** Rejected: every log entry must name an operator today, and changing that later would change data stored on live deployments.
- **Any name, given on each call.** Rejected: a typo or personal data could reach the log, and turning the call on would need a separate setting.
- **One fixed name for the application.** Rejected: the log could not say which of an application's checks had issued a link.
- **Never for an operator's record.** Rejected: a host could not recover a deployment's only operator.

## Consequences

- An operator log entry names who or what acted: an operator's record, or a declared name.
- When members are shown the operator log entries on their own record, links issued this way are included, with the declared name. Applications choose names they are content for members to read.
- The operator check runs when the link is issued. A member who becomes an operator while a link is outstanding can still be rebound with it, for up to 24 hours, unless the link is ended first ([ADR 0017](0017-a-suspension-or-a-use-ends-a-members-rebind-links.md)).
- No link is issued for a suspended or removed member, under any name. The application is told which they are, so a route that passes the reason on reveals it.
- The call covers rebind links only. Every other built-in operator action, lookups included, still needs an operator.
- An entry under a declared name has no person behind it to sign it. If operator actions are later signed, or need several operators' approval, that design has to say what happens to links issued this way.
