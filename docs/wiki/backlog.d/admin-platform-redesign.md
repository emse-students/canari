## Redesign `/admin/platform` as a hub of sections (owner, 2026-12-23)

target: 1.12.5

The page carries about twenty blocks in one form with one Save, plus the Lydia terms, the signalling
schemes and the journal. The design and the full inventory are in
[admin-platform-redesign](../frontend/admin-platform-redesign.md): a six-row hub (urgence, paiements,
fonctions, donnees, annonce, dispositifs de signalement) plus the journal, one sub-page per section, each
saving only its own fields, room left for the Lydia credentials screen
(`feat/lydia-credentials-admin`). No build until the owner answers.

**Decided by the owner, 2026-12-23** ([decision](../decisions/2026-12-23/admin-platform-redesign.md)): layout A (hub and
sub-pages), a rollout switch removed one release after its value has been final for a full stable (only calls,
lives, mail and payments stay as kill switches), one "Paiements" row, one sentence of consequence for the five
risky changes. **Built in the pull request that records the decision**; what is left in this entry:

1. **Remove the switches that qualify**, one pull request per switch (the code, the column, the Paraglide keys, the
   mirrored tests of the five-copy "agree" files). Read the journal and `GET /api/version` on the estate FIRST;
   this entry was written without production access, from the wiki:
   - **kill switches, never removed**: `calls_mode`, `lives_mode`, `mail_mode`, the payment provider.
   - **not yet final in production**: `call_relay` (a real configuration with work left): its clock starts the day it
     is flipped for good.
   - **DONE 2026-12-26** (lead's decision, from a read-only production reading): `checkpoint_skip_mode` and
     `call_answer_unlock_mode` were set to `on` in production on 2026-12-14 and never changed, four stables
     shipped after (1.12.0 to 1.12.3), so both were removed in ONE pull request: the code keeps the `on`
     behaviour, the admin row, the Paraglide keys and the five-copy "agree" tests are gone, `/api/version`
     publishes the constants (legacy clients), and the columns wait for
     [their held drop](drop-answer-unlock-checkpoint-skip-columns.md). `push_mode` is retired (#5369, #5409).
   - **DONE 2026-12-27** (lead's decision, from a read-only production reading): `group_calls_mode` was set to `mesh`
     in production on 2026-12-14 and never changed, four stables shipped after (1.12.0 to 1.12.3), so it was removed
     in ONE pull request the same way: a group call is always open on the mesh, `/api/version` publishes
     `calls.groupMode` as the constant `mesh`, and the column waits for
     [its held drop](drop-group-calls-mode-column.md).
2. **A look** on a phone and a desktop, light and dark, at a doubled root font.
