## The VSS reporting scheme in Canari - end-to-end encrypted dossiers, anonymous chat, signed referent chain (owner, 2026-12-15)

target: 1.12.0

_2026-12-17: retargeted from `1.11.0` (shipped 2026-12-16); the sealing redesigned, [vss-dossiers](../protocols/vss-dossiers.md)._

Designed with the owner on 2026-12-15 ([design](../vss-reporting.md),
[decisions](../decisions/2026-12-15/the-vss-reporting-scheme-framing.md)); slices 1 and 2 are built. It replaces
a hosted web form with dossiers only the named referents can read: one key per dossier,
anonymous or identified deposit, a chat with the referents, a referent chain signed from the
salaried referent and verified by the app, handover by cooptation, multi-campus dispositifs (one
created).

Four slices, each behind the deploy switch `VSS_ENABLED`, OFF by default, each a DRAFT pull request,
the crypto ones deep-reviewed: (1, BUILT) the Rust core and the server - dispositifs, the chain, the
unauthenticated channel, proof-of-work; (2, BUILT) the bindings, the depositor's form, deposit and chat; (3, next) the referents'
space and handover; (4) retention, deferred erase, consented export.

The owner wants an unadvertised demonstration in production; it is a flip of the switch after the
readings pass on dev. Owed before it opens to anybody: the
privacy policy's paragraph, the public face of register row C42. Still open: the
numbers the referents owe (retention, erase delay, form questions, emergency resources).

Left out of slice 2, each owed before or with slice 3:

- **Attachments**, which the owner wants in the demonstration: their own anonymous, padded blob routes.
- **The identity signature is made and not yet CHECKED**: the referents' space does it, against the account's
  published device keys, and shows what it proves.
- **Keeping the code on the phone**, in its secure store, if the depositor asks; today it is written down.
- **The creator's name** on the welcome page: the chain holds an account, the signed names could hold it.

Found while reviewing slice 1, for the slices that can act on them:

- **Slice 3**: tell the referents when a colleague's account is deleted: the chain keeps them in post
  until somebody removes them.
- **Before the switch is flipped**: check that nothing in front of our nginx writes an access line for
  `/api/public/vss/`, and that PostgreSQL logs no statement. Check too that the pages and these routes answer
  on the one name the protocol allows: the image serves them on whatever name reaches it.
