## The VSS reporting scheme in Canari - end-to-end encrypted dossiers, anonymous chat, signed referent chain (owner, 2026-12-15)

target: 1.12.1

_2026-12-17: retargeted from `1.11.0` (shipped 2026-12-16); the sealing redesigned, [vss-dossiers](../protocols/vss-dossiers.md)._

Designed with the owner on 2026-12-15 ([design](../vss-reporting.md),
[decisions](../decisions/2026-12-15/the-vss-reporting-scheme-framing.md)); slices 1 and 2 are built. It replaces
a hosted web form with dossiers only the named referents can read: one key per dossier,
anonymous or identified deposit, a chat with the referents, a referent chain signed from the
salaried referent and verified by the app, handover by cooptation, multi-campus dispositifs (one
created).

Four slices, each behind the deploy switch `VSS_ENABLED`, OFF by default, each a DRAFT pull request,
the crypto ones deep-reviewed: (1, BUILT) the Rust core and the server - dispositifs, the chain, the
unauthenticated channel, proof-of-work; (2, BUILT) the bindings, the depositor's form, deposit and chat; (3a, BUILT) the referents'
space, the team, cooptation face to face, the handover walk, the signed document; (3b, next) below; (4) the states and their
reminder, retention, deferred erase, consented export.

The owner wants an unadvertised demonstration in production; it is a flip of the switch after the
readings pass on dev. Owed before it opens to anybody: the
privacy policy's paragraph, the public face of register row C42. Still open: the
numbers the referents owe (retention, erase delay, form questions, emergency resources).

Slice 3b, owed before the demonstration opens unless marked. **The owner, 2026-12-19: the demonstration
waits for the whole of 3b**. The referent key's own keystore path shipped in `1.12.0-alpha.1` and was
read on both bench phones on 2026-12-19 ([the reading](../vss-referents-space.md#bench-reading-2026-12-19)).

- **Waiting for the owner (asked 2026-12-19)**: keeping the code on the phone, in its secure store, if the
  depositor asks (today it is written down; a code on the phone is what a coercer looks for), and the
  creator's name on the welcome page (the chain holds an account, the signed names could hold it).

Found while reviewing slice 1, for the slices that can act on them:

- **Before the switch is flipped**: check that nothing in front of our nginx writes an access line for
  `/api/public/vss/`, and that PostgreSQL logs no statement. Check too that the pages and these routes answer
  on the one name the protocol allows: the image serves them on whatever name reaches it.
