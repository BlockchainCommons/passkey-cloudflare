# A suspension, or the use of one link, ends a member's rebind links

Suspending a member ends every rebind link of theirs that has not been used, and resuming ends any that remain. Using one link ends the member's others. Making a link leaves earlier ones working. No link is made for a suspended or removed member, and the refusal says which they are.

The identity record does the ending itself, in the same transaction as the suspension, the resume or the rebind (`suspend`, `resume` and `rebind` in `identity/record.ts`).

**Why a suspension ends links.** Whoever uses a rebind link is signed in as the member. An operator suspends a member to stop whoever has access to their record, and that can include someone holding a link. If the suspension only blocked the link, it would work again at the resume, for the rest of its 24 hours. This matters most when the application issues links with no operator ([ADR 0016](0016-an-app-may-issue-a-rebind-link-under-a-declared-name.md)): if the secret that guards its route leaks, suspending a member ends the links already made for them with it.

**Why a resume ends them too.** The record makes no link while it is suspended, so a resume should find none. Ending any that remain makes the rule hold whatever put the link there: no link outlives a suspension.

**Why using one link ends the others.** A member needs one link to get back in. Once it has been used, any other is a spare way into the record that nobody is waiting for.

**Why making a link does not end earlier ones.** If it did, anyone able to make links could cancel a good one before the member used it.

**Why a suspended or removed member is sent no link.** A link made during a suspension would have started working at the resume, and one made after a removal would never have worked, with nothing to say so. The refusal goes to an operator or to the application, both of whom may know the member's state, and it tells them what to do: resume the member first, or stop trying.

## Considered Options

- **Block links during a suspension and let them work again after it.** Rejected: this was the earlier behavior, and it gave a link's holder their access back at the resume.
- **Let a new link end the older ones.** Rejected, for the reason above.
- **Tell the holder that their link was ended.** Rejected: an ended link is refused as a used one is, so its holder does not learn that the member was suspended.

## Consequences

- To end a link sent to the wrong place, an operator suspends and resumes the member. That also signs the member out everywhere. No action ends one link alone.
- After a resume, a member who still needs a link has to be sent a new one.
- A rebind that is refused ends no link, so a failed attempt does not cost the member a good one.
- A member can be suspended or removed after the check and before the link is stored. The record then refuses to store it, with the same two reasons, and the log entry already written stands for an undone action.
- The refusal tells an operator or the application that the member is suspended or removed, and writes no log entry, as no refusal before the entry does. This is an exception to [ADR 0010](0010-what-an-operator-sees.md), under which a member's state is seen through a logged lookup. It shows that one fact and none of the counts.
- A removal ends no links. The removed record refuses them for good.
- Recovering with a code, signing in or becoming an operator ends no links. They last until one is used, the member is suspended or 24 hours pass.
