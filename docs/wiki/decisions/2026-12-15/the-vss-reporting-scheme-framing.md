# The VSS reporting scheme is hosted in Canari, end-to-end encrypted to named referents only

Decided by the owner on 2026-12-15, every answer the recommended option unless said otherwise.
Charter principles 1 (your messages are yours), 4 (independence) and 6 (kindness),
[principes](../../../principes.md). The design that applies them is
[vss-reporting](../../vss-reporting.md); the work is
[vss-reporting-scheme](../../backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks).

- **Anonymity is chosen at each deposit**: anonymous (no account-dossier link anywhere, follow-up
  code) or identified.
- **Anyone may deposit**: Canari accounts, and people without one from a public page.
- **Readers**: the named referents only, end-to-end encrypted; no Canari administrator, no server;
  **no recovery key** (losing every referent loses the dossiers).
- **Built natively in Canari**, not a separate whistleblowing tool.
- **The depositor sees the referents and may exclude any**, the salaried referent excepted.
- **Referents are coopted** by referents in post, from a one-time setup by the salaried referent; no
  administrator can add himself.
- **Retention is long but bounded after closure, extendable by a recorded decision.** Two
  needs met here: a dossier may serve years later, and a depositor able to erase at once could be
  pressured to. Hence:
- **Withdraw is immediate, erase is deferred and cancellable**, the referents being told.
- **A dossier leaves Canari only with the depositor's explicit consent**, recorded.
- **A chat between depositor and referents, anonymous or not**, reusing the messaging and MLS (the
  owner's own addition); **referents speak under their own names**.
- **Depositor notifications are neutral and opt-in**; none without an account.
- **Handover**: a new referent receives every dossier except those where they were excluded, the
  depositor is told and may exclude them.
- **Identified mode is signed with the account's Canari identity.**
- **The referent list is a signed chain from the demo on.**
- **The demonstration runs in production, unadvertised** [superseded 2026-12-19: [production holds no standing demonstration](../2026-12-19/vss-switched-on-in-production-without-a-scheme.md)] (the owner: no communication, so no
  concern); direct URL, banner, fictional referents.
- **The form reuses Canari's form builder, with fewer options**; attachments from the demo on;
  **referents' private tags** for cross-checking; the form is edited by the referents, signed.
- **States**: received, taken in charge, closed, withdrawn, visible to the depositor.
- **Spam on the no-account page**: browser proof-of-work, no captcha.
- **Emergency resources** on the deposit screen, editable by the referents.
- **The referents' space**: an unlock at every entry; neutral notifications plus one reminder to the
  salaried referent when nobody takes a dossier in charge; an automatic acknowledgement.
- **Entry point: the main menu only** (the owner: the association has no page of its own in Canari).
- **Multi-campus**: several dispositifs in the model, one created (the Saint-Etienne campus'
  association); anyone deposits with any, choosing it; a root signs its own succession, else two
  referents do; a Canari administrator creates a dispositif and its root in public, never a member.

## Changed by the lead's design pass, 2026-12-17 (told to the owner the same day)

The owner's product decisions stand. Three mechanisms behind them changed, for the reasons in
[vss-dossiers](../../protocols/vss-dossiers.md): a dossier has its own key instead of an MLS group (a
newcomer and a follow-up code must read the past); the root's fingerprint ships in the app, so a new
dispositif opens to real deposits with a release; a cooptation is confirmed face to face.
