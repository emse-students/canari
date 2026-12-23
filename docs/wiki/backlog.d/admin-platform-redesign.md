## Redesign `/admin/platform` as a hub of sections (owner, 2026-12-23)

target: 1.12.4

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

1. **The "Identifiants" row** of Paiements: the Lydia credentials branch (`feat/lydia-credentials-admin`) adds its
   entry to `frontend/src/lib/admin/platformSections.ts` and its component, and nothing else on the page changes.
2. **Remove the switches that qualify**, one pull request per switch (the code, the column, the Paraglide keys, the
   mirrored tests of the five-copy "agree" files). Read the journal and `GET /api/version` on the estate FIRST;
   this entry was written without production access, from the wiki:
   - **qualifies now**: `live_replays_mode` (turned `on` in production on 2026-11-19, several stables since).
   - **kill switches, never removed**: `calls_mode`, `lives_mode`, `mail_mode`, the payment provider.
   - **not yet final in production**: `group_calls_mode` and `call_relay` (off in production at last notes),
     `push_mode` (never `wake`), `checkpoint_skip_mode` and `call_answer_unlock_mode` (off, waiting on readings):
     each starts its clock the day it is flipped for good.
3. **Plain-words journal**: a label per setting instead of the field name (`pushMode`).
4. **A look** on a phone and a desktop, light and dark, at a doubled root font.
