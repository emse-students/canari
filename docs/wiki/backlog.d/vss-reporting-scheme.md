## The VSS reporting scheme in Canari - end-to-end encrypted dossiers, anonymous chat, signed referent chain (owner, 2026-12-15)

target: 1.12.0

_2026-12-17: retargeted from `1.11.0` (shipped 2026-12-16); the sealing redesigned, [vss-dossiers](../protocols/vss-dossiers.md)._

Designed with the owner on 2026-12-15 ([design](../vss-reporting.md),
[decisions](../decisions/2026-12-15/the-vss-reporting-scheme-framing.md)); slice 1 is built. It replaces
a hosted web form with dossiers only the named referents can read: one key per dossier,
anonymous or identified deposit, a chat with the referents, a referent chain signed from the
salaried referent and verified by the app, handover by cooptation, multi-campus dispositifs (one
created).

Four slices, each behind the deploy switch `VSS_ENABLED`, OFF by default, each a DRAFT pull request,
the crypto ones deep-reviewed: (1, BUILT) the Rust core and the server - dispositifs, the chain, the
unauthenticated channel, proof-of-work; (2, next) the bindings, the depositor's form, deposit and chat; (3) the referents'
space and handover; (4) retention, deferred erase, consented export.

The owner wants an unadvertised demonstration in production; it is a flip of the switch after the
readings pass on dev. Owed before it opens to anybody: the
privacy policy's paragraph, the public face of register row C42. Still open: the
numbers the referents owe (retention, erase delay, form questions, emergency resources).

Found while reviewing slice 1, for the slices that can act on them:

- **Slice 2**: when an exclusion would block others, ask the depositor which of those phones they
  still trust, and show who would then read: keeping a phone also trusts everybody it brought. Send ONLY
  phones the exclusion would block; the rule accepts any, and one sent needlessly survives a later
  exclusion of whoever brought it ([the devices kept](../protocols/vss-dossiers.md#a-dossier-is-one-signed-log)).
- **Slice 3**: tell the referents when a colleague's account is deleted: the chain keeps them in post
  until somebody removes them.
- **Before the switch is flipped**: check that nothing in front of our nginx writes an access line for
  `/api/public/vss/`, and that PostgreSQL logs no statement.
