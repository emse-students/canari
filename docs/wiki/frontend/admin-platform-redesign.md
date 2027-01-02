# The platform admin page, redesigned (`/admin/platform`) - design proposal

**Status: DECIDED and BUILT (layout A), 2026-12-23** - the owner took every recommended answer ([decision](../decisions/2026-12-23/admin-platform-redesign.md)); the page below began as the proposal and section 3 says what was built. (owner, 2026-12-23: *"https://canari.emse.fr/admin/platform
meriterait d'etre refondue, il y a vraiment beaucoup de choses dessus maintenant"*). The backlog
entry is [admin-platform-redesign](../backlog.d/admin-platform-redesign.md). The page today is
described in [admin](modules/admin.md#platform-configuration-adminplatform), whose table is out of
date (it lists three settings; the page carries about twenty).

It reuses, without reopening them, the hub of [section-navigation](section-navigation.md) (`SectionHub`,
`Breadcrumb`, one table per area deciding both the row and the route guard) and the visual scale of
[design-reference](design-reference.md). Charter: principle 7 (simplicity) decides the shape; principle
1 shapes the Lydia and signalling rows (the admin never reads a dossier or a key).

## 1. Inventory (as of `origin/main`, 2026-12-23)

ONE route, `frontend/src/routes/admin/platform/+page.svelte` (967 lines, the largest page of
`/admin`), gated by `GLOBAL` in `lib/admin/adminSections.ts` (group `config`). It mounts four
components: `LydiaContractPanel`, `VssSchemePanel`, `PlatformConfigJournal`, `RetentionAppliedNotice`.
The first form is ONE `PATCH /api/users/admin/platform` that sends only the fields that differ from
the last answer (so a stale form cannot reopen what another admin closed); that property must
survive the split.

| # | Block | What it does | Kind | Frequency | Server route |
|---|---|---|---|---|---|
| 1 | Maintenance toggle + message | blocks everyone but platform admins | emergency switch | emergency | `PATCH /api/users/admin/platform` |
| 2 | Minimum client version | blocks older apps, the store is the only way out | dangerous setting | rare (after a stable reached both stores) | same |
| 3 | Payment provider (`lydia` or disabled) | all payments go through it, at once | setting + emergency | rare | same |
| 4 | "Remettre en vente les produits retenus" | releases shop items held while payments were off | one-off action | rare, after 3 | `POST .../release-withheld-products` |
| 5 | Calls (off / audio / audio + video) | opens or shuts calls | rollout switch / kill switch | rare | same |
| 6 | Group calls (off / mesh) - REMOVED 2026-12-27 | group calls, peer to peer | rollout switch | rare | same |
| 7 | Group call relay (none / our server / Cloudflare) | where group media goes | rollout switch | rare | same |
| 8 | Lives (off / on) | opens lives | rollout switch / kill switch | rare | same |
| 9 | Live replays (off / on) - REMOVED 2026-12-24 | keeps a live as a replay | rollout switch | rare | same |
| 10 | Push mode (full / wake) | what Google and Apple see in a notification | privacy setting | rare | same |
| 11 | Checkpoint skip (off / on) - REMOVED 2026-12-26 | defers the encryption-state save on phones | rollout switch | rare | same |
| 12 | Answer a call without the app lock - REMOVED 2026-12-26 | phones only | rollout switch | rare | same |
| 13 | Mail client (off / on) | shows the Mail tab | rollout switch | rare | same |
| 14 | Largest upload (MB) | one ceiling for every file | setting | rare | same |
| 15 | Four retention durations (days) | reels, live replays, chat reels, idle files | setting, feeds the privacy policy | rare | same |
| 16 | Retention-applied notice (+ "Renvoyer") | says whether media-service applies the durations | monitoring + repair | after 15 | `GET .../retention-applied` |
| 17 | Announcement (six fields, publish, retire) | one message shown once per account | content to manage | occasional | `GET/PUT/DELETE .../announcement` |
| 18 | Lydia contract terms (anniversary, target, VAT, fees, bands, year counter, breakdown) | the partnership terms and the yearly counter | confidential setting + monitoring | rare | `GET/PUT .../lydia-contract` |
| 19 | "Dispositifs de signalement" (VSS schemes) | creates a scheme and names its employee referent | list to manage, irreversible | one-off | VSS admin routes |
| 20 | "Historique des reglages" (journal) | who changed what, from, to, when | monitoring | when something looks wrong | `GET .../journal` |

**Counts.** 20 blocks: 8 settings (2, 3, 10, 14, 15 and the maintenance message), 8 rollout switches (5
to 9, 11 to 13), 1 emergency switch (1), 3 one-off or repair actions (4, 16 resend, 19), 2 content or
list managers (17, 19), 3 monitoring views (16, 18 counter, 20). The first 15 sit in ONE form with ONE
Save button: a maintenance toggle and a retention duration share a button.

**What is wrong today.**
- Nothing orders the blocks by risk or by use: the emergency switch, the quietest setting and the
  longest hint sit in one scroll, and the save button is far from the field it saves.
- Every control carries a paragraph of hint inline (some of 60 words), against the rule of
  explanations behind an (i).
- Jargon reaches the admin: "mesh", "checkpoint", "Pair a pair", "Cloudflare Realtime", "semver".
- Two blocks are not platform configuration: the announcement is communication, the Lydia terms and
  the provider belong with payments.
- The Lydia and VSS panels each own their save logic and their feedback, unlike the form.

**Obsolete or soon obsolete.** Each of these is a switch whose feature shipped; its value must be
read from `GET /api/version` and the admin journal BEFORE removal, never inferred from this page:
- Checkpoint skip and call answer without the app lock (rows 11 and 12 of the first inventory): REMOVED 2026-12-26, both `on` in production since 2026-12-14 and four stables shipped since (1.12.0 to 1.12.3); the columns stay as dead columns until [their held drop](../backlog.d/drop-answer-unlock-checkpoint-skip-columns.md).
- Group calls (row 6): REMOVED 2026-12-27, `mesh` in production since 2026-12-14 and four stables shipped since (1.12.0 to 1.12.3); the column stays as a dead column until [its held drop](../backlog.d/drop-group-calls-mode-column.md). The group call relay (7) stays: a real configuration with work left.
- Live replays (9): REMOVED 2026-12-24; it was turned `on` in production on 2026-11-19 ([live-replays](../live-replays.md));
  nothing else depends on `off` except the kill-switch value.
- Lives (8) and Calls (5): shipped, but a live or a call can pour load on the host, so they stay as
  KILL switches (see 2.3), no longer as rollout switches.
- Mail client (13): rolled out; the relay has its own server-side switch.
- Group calls and relay (6, 7): still behind the switch in production per the calls pages, so they
  stay until the readings pass.
- Push mode `wake` (10) has never been used in production; it is a standing privacy lever, kept but
  moved to "Donnees".
- Checkpoint skip (11) and answer-without-lock (12): off pending readings, kept until then.
- Demo-only things: the VSS "demonstration" tick is the only one; it stays (it is how a scheme is
  tried), but only on the creation form.

## 2. Proposal

### 2.1 The rule that keeps the page small

**A rollout switch is deleted, with its dead branch, the release after its value has been the final one for a full
stable.** What remains is a short list of KILL switches (calls, lives, mail, payments), which are
emergency tools and belong together. The journal shows when each was flipped, so nothing is lost.

### 2.2 Recommended: a hub of six rows, one sub-page each (layout A)

The same pattern as the association settings hub and `/admin` itself: `SectionHub` rows, a breadcrumb,
each section its own route (`/admin/platform/<section>`), one table (`platformSections.ts`) deciding
the row AND the route guard, an unknown or unauthorised section sent back to the hub. Every
sub-page saves ITS fields only, with the same diff-only PATCH (the helper moves to
`lib/admin/platformConfig.ts`, shared by all sub-pages).

```
Plateforme                              (hub, one column)
+--------------------------------------------------+
| Urgence                                          |
|  [!] Maintenance et version minimale        >    |  summary: "Maintenance : non"
|  [$] Paiements                              >    |  summary: "Lydia, actifs"
| Fonctions                                        |
|  [~] Fonctions de l'app                     >    |  summary: "2 coupees"
|  [#] Donnees et conservation                >    |  summary: "Fichiers 200 Mo"
| Communication                                    |
|  [i] Annonce                                >    |  summary: "Aucune"
|  [v] Dispositifs de signalement             >    |  summary: "1 dispositif"
|                                                  |
|  Historique des reglages                    >    |
+--------------------------------------------------+

Plateforme > Maintenance et version minimale
+--------------------------------------------------+
| Maintenance            [ Off ] (i)               |
|   Message  [______________________]              |
| Version minimale       [ 1.12.2 ]  (i)           |
|                                                  |
| Derniers changements:  3 lignes + "Tout voir"    |
|                              [ Enregistrer ]     |
+--------------------------------------------------+
```

Placement of every item (numbers of section 1):

| Row | Holds | Notes |
|---|---|---|
| Maintenance et version minimale | 1, 2 | emergency first; the store-order warning behind an (i) AND repeated in the confirmation |
| Paiements | 3, 4, 18, and the coming Lydia credentials screen | one home for money; see 2.4 |
| Fonctions de l'app | 5 to 9, 11 to 13 | a list of switches, each a plain label plus an (i); "Appels de groupe" and "Relais" fold under "Appels" as one group while they stay |
| Donnees et conservation | 10, 14, 15, 16 | everything the privacy policy quotes; the policy link sits here |
| Annonce | 17 | moved from the bottom of the config page; the two-language rule behind an (i) |
| Dispositifs de signalement | 19 | its own row, the VSS panel unchanged, more room to grow |
| Historique des reglages | 20 | a sub-page, plus the last three lines inline on each sub-page |

**Hub summaries** use only values already loaded by the one `GET /api/users/admin/platform` (the hub
reads it once, the sub-pages reuse it through a store), never a new probe.

**Text diet.** A label of at most six words, a hint only behind an (i) pill (the existing pill
component), jargon replaced: "Appels de groupe" with "Jusqu'a 4 personnes", "Notifications
discretes" for wake mode, "Version minimale de l'app" without "semver". Exact French is part of the
build, written on the first draft through Paraglide.

**Confirmations** (the existing `showConfirm`, a sentence saying the consequence):

| Action | Confirm | Why |
|---|---|---|
| Maintenance on | yes, danger | locks everyone out |
| Raise the minimum version | yes, danger, with the store sequence | locks mobile users out if a store lags |
| Payments disabled | yes | stops every payment at once |
| Calls or lives off | yes | cuts what is running |
| Retention shortened | yes | new content only, but irreversible for it |
| Announcement replace or retire | yes (exists) | seen-rows are keyed by announcement |
| Create a VSS scheme | yes (exists) | the referent cannot be changed after |
| Group calls or mail turned off (live replays: switch removed 2026-12-24) | yes (added by review) | a user-facing outage like calls off |
| Everything else | no | the journal is the undo |

### 2.3 Alternatives

**B. One page, sticky tabs** (Urgence / Fonctions / Donnees / Paiements / Annonce / Signalement).
One route, no navigation cost, one load of the config.

```
Plateforme
[Urgence][Fonctions][Donnees][Paiements][Annonce][Signalement]
+------------------------------------------+
| ...the active tab's form...   [Enregistrer]|
+------------------------------------------+
```

Cheaper to build, but it breaks the rule that more than three entries become a hub
([section-navigation](section-navigation.md)), a tab is not a shareable link without more code, and six
tabs overflow on a phone. Choose it only if the owner wants one load and no deep links.

**C. One page, collapsed groups plus a search box.**

```
Plateforme       [ Chercher un reglage... ]
v Urgence      (open)
> Fonctions    (closed, "2 coupees")
> Donnees      > Paiements   > Annonce   > Signalement
```

The fastest to ship (the current page minus its scroll) and good for an admin who knows what they want,
but one Save button per group in one page recreates today's stale-form hazard, and it does not match any
other admin page. Not recommended.

**Recommendation: A.** It is the pattern the owner already approved for `/admin` and association
settings, it gives the Lydia screen a place without touching the others, and a section is a link that
can be sent in a message.

### 2.4 Room for the two coming screens

- **Lydia credentials** (Provider pair, every association's Business key, checks, event history; built in
  branch `feat/lydia-credentials-admin`, NOT here). The "Paiements" row opens a small sub-hub: *Fournisseur*
  (3, 4), *Contrat Lydia* (18), *Identifiants* (the new screen, one row, a link to its own route). The new
  branch can land its route first; this redesign then only adds a row to `platformSections.ts`. Principle 1
  holds: the screen shows state (present, checked, last event), never a key.
- **VSS schemes** keep `VssSchemePanel` as it is inside its own sub-page; a list of existing schemes with
  their state is the natural growth, and it needs no change elsewhere.

### 2.5 What changes in code

1. `platformSections.ts` (keys, `mayOpenPlatformSection`, trail, href), `routes/admin/platform/[[section]]`,
   the hub page and one component per section, each under 250 lines.
2. `lib/admin/platformConfig.ts`: the load, the diff and the PATCH, shared, with the existing refusal
   handling (`WITHHELD_RELEASE_INCOMPLETE`).
3. The eight existing `page.*.svelte.test.ts` files follow their fields to the sub-pages; a test pins
   that a sub-page never sends a field it does not own (mutation: send the whole form and it fails).
4. `admin.md` and `adminSections.ts` summaries rewritten; Paraglide keys renamed, never duplicated.
5. Old URL: `/admin/platform` stays the hub; no redirect needed.

### 2.6 Not in this chantier

No server change, no new setting, no deletion of a switch (that is the owner's question 2 below, and a
release of its own), no look at `/admin` itself.

## 3. As built

`lib/admin/platformSections.ts` (the table: hub rows, route guard, breadcrumb), `platformConfig.ts` (the type, `PLATFORM_OWNED_FIELDS`, `changedOwnedFields`), `platformConfig.svelte.ts` (the one load and save), `platformConfirmations.ts` (the sentences of 2.2), `platformOptions.ts` (one label per mode). Routes: `routes/admin/platform/+page.svelte` (hub) and `[...section]/+page.svelte` (one section; an unknown name goes back to the hub). Components in `lib/components/admin/platform/`: `PlatformSection` (load, a draft of the owned fields, diff-only save, confirmation, last three journal lines), `PlatformSwitch` (label, (i) pill, picker), and one component per section. The tests that pin it: `platformConfig.test.ts` (a save never sends a field the section does not own: mutate the loop over `owned` and it fails), `platformSections.test.ts`, `platform/platformSections.svelte.test.ts`.

**The "Identifiants" row is built** (the Lydia credentials branch): `payments/credentials` under `payments` in `platformSections.ts`, component `CredentialsSection`, its hub line read from `lydiaCredentialsState.svelte.ts`. No switch was removed (decision 2). The journal reads a setting by its picker's label and a mode by its option label (`platformJournalLabels.ts`, typed over the config keys; an unknown field or value shows as the server spelled it and logs).

**Every admin page header is `lib/components/admin/AdminPageHeader.svelte`** (2027-01-02): the icon tile is `shrink-0`, title and sentence wrap, and a page action drops below them when there is no room. Five hand-written copies had squashed the tile to a sliver at a doubled font (Mi 9T). Pinned by `AdminPageHeader.svelte.test.ts`.

## 4. Owed

Light and dark passed on the Mi 9T on 2027-01-02; the doubled-font look is owed again, and the desktop look is still owed ([entry](../backlog.d/admin-platform-redesign.md)).
