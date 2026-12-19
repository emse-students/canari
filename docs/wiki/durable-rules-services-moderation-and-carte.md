# Rules: reporting, blocking and the carte

Reporting lets a reader flag a post to moderators; blocking is a private gesture between two people. The carte de la Vie Asso is the poster and directory of associations, rendered in the browser and published as a resolved document. Read the rules below before changing a retention, a block check or the carte export.

## Where the code is

- `apps/social-service/src/moderation/` - reports (`content-report.entity.ts`, `moderation.service.ts`).
- `apps/chat-delivery-service/src/controllers/members.controller.ts` - `addGroupMember`, where a block is enforced.
- `apps/core-service/src/users/users.controller.ts` - the `block-status` route.
- `apps/social-service/src/associations/poster.service.ts` and `frontend/src/lib/carte/` - the carte; `frontend/src/lib/pdf/searchableRaster.ts` - the PDF text layer.

## Rules

### Blocking and reporting

- **A block is enforced at the mutations, never by hiding someone from search.** Because a known user id bypasses any search filter; the absence of a membership row is what stops a Welcome from being built. The search exclusion is a courtesy on top. Enforced by: `members.controller.blocks.spec.ts`.
- **Read a block symmetrically, at every consumer.** Because asking only "did the target block the caller" lets the blocker reopen the conversation they closed, and asking only the other way lets the blocked party find them. One row, both directions.
- **Creation paths ask `block-status` before building; the commit-time refusal is only the backstop.** Because a refusal at commit lands after the group exists and the Welcomes are out. A failure to ask (core-service unreachable) stops the creation; it never passes for "nobody blocked anybody".
- **A block leaves no record a third party reads.** No moderator count, no aggregate, no notification to the blocked person, because blocks are private break-ups. Someone who wants a moderator files a report, a separate deliberate act; the profile offers the two as two controls.
- **One retention per table, in one place, never as a side effect of a GET.** Because a purge fired from a moderator's page load emptied the population before the weekly purge could, and made reading destructive. The weekly purge is `purgeResolvedContentReports` in `forms-reminder.scheduler.ts`.
- **A retention clock is the column the policy names.** "90 days after a moderator answered" runs on `reviewedAt` (falling back to `createdAt` only when unreviewed), because `createdAt` would purge an old report the day after it is handled.
- **A dismissal is an answer.** The duplicate check for a report is per person per subject whatever became of the first attempt (not scoped to `status: 'pending'`), because otherwise one person can re-file after every rejection.
- **Do not declare a report type the product cannot produce.** A `contentType: 'message'` branch read as a capability, but message bodies are ciphertext so no preview exists, and reporting a message is a decision about what the reporter discloses.
- **Before arbitrating between two mechanisms, count which one runs.** Because one of two report stores had never been written to; one `SELECT count(*)` turned a migration into a `DROP COLUMN`.

### Carte de la Vie Asso

- **A published carte is the poster resolved (poster pixels plus `stage`), never fractions or a layout.** Because the showcase decides nothing; what it is not told it cannot copy.
- **Association identity joins live; the displayed members are a snapshot.** A roster edit therefore republishes.
- **Both repos must agree on the fonts.** Otherwise every measured box is wrong.
- **Carry a member's name as parts and keep one comparator.** A joined display name cannot be sorted by surname, and splitting on whitespace guesses wrong on compound surnames, nicknames and mononyms. Use the family-name and given-name columns (`listMembersPublic` already does); the preview and the published document share the one sort.
- **A fallback that hides an `<img>` must remove it.** The rasteriser (snapdom) replaces every image it cannot inline, `display:none` included, with an in-flow box reading `img`; set `placeholders: false` for whatever remains.
- **Never assign `on*` properties on a node you did not create.** The property has one slot and belongs to the call site; waiting for images with `img.onerror = ...` deleted the trombinoscope's own error handler. Use `addEventListener` with `{ once: true }`.
- **A layout already decided by the browser is read, never re-derived.** The PDF text layer measures each run's line boxes and draws each line at its own baseline; re-wrapping with `splitTextToSize` uses different metrics and breaks mid-word. `text-transform` travels with the text, because a line read from a text node carries the original case.

## See also

- [moderation-and-blocking](moderation-and-blocking.md)
- [carte-vie-asso](carte-vie-asso.md) (the directory order, the hidden image and the PDF line breaks have their own sections)
