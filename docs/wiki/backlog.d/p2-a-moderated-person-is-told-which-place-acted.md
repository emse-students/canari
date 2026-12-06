## P2 - a person whose bio a moderator erased is never told

target: 1.9.0

_2026-12-06: the rest of this entry shipped (a hidden or deleted post, CanaReel, replay and comment, and a mute, are told by a `moderation_notice` bell row written from the journal row; one's own hidden post and replay open read-only) - [the mechanism](../moderation-and-blocking.md#the-notice-of-a-moderation-act-decision-14-built-2026-12-06). What is left is the bio erasure, and [the reason on a hide and a delete](p2-a-moderation-act-carries-its-reason-to-the-notice.md)._

**Owner, 2026-11-15** ([moderation-authority](../moderation-authority.md#the-journal-and-the-notice),
decision 14, *"Savoir seulement"*): the person whose content was hidden or deleted sees WHICH PLACE
acted, never the person who did, and the reason when one was given. There is no appeal inside the app.
Decision 16 adds the bio: *"the person is told (decision 14)"*.

**Today** an erased bio is the one act of the list that tells nobody. The erasure lives in
core-service (`bio_erasures`, [the mechanism](../moderation-and-blocking.md#a-moderator-erases-a-bio-decision-16-2026-11-30));
the notice lives in social-service (`moderation/moderation-notice.ts`), whose row is written from a
journal row in the act's own transaction. The two are different databases' services, so the notice
cannot join the erasure's transaction.

**The change.** After core-service commits an erasure, it asks social-service over the internal channel
(`internalSocialRequestConfig`, as the scope question already does) to write the notice - the place that
acted and the reason, never the actor - and the call must be IDEMPOTENT from durable state, not a clock:
key it on the `bio_erasures` row id (a unique `meta` key on the bell row, or the row's id as the
`postId`), so a retry after a lost answer writes nothing twice, and a failure is logged at warn and
retried by the erasure's own retry rather than swallowed. The place is the platform for a platform admin;
for a BDE moderator the BDE of a space the person belongs to (`actingPlace`). Text and client are
shipped: the sentence for a bio is the only new Paraglide string (`notif_moderation_erased_bio`) and
`subject: 'account'`, `action: 'erased'` the only new `meta` pair.

**Proof.** A core-service spec that an erasure asks for the notice once and a repeat asks for none; a
social-service spec that the internal route writes one row naming the place and never the actor, and none
for an erasure by the person themselves; the client row draws it.
