# The first real VSS scheme - the runbook (2026-12-23)

**What this page is**: the ordered steps from "an administrator creates the scheme" to "real deposits are
open", who does each on which screen, and how to check each one. The design is
[vss-reporting](vss-reporting.md), the chain and its pins [vss-dossiers](protocols/vss-dossiers.md#the-referent-chain),
the referents' screens [vss-referents-space](vss-referents-space.md). Owner decision of 2026-12-23: the
owner creates the school's scheme himself, in production, with the association's salaried referent as root
([decision](decisions/2026-12-23/vss-the-first-real-scheme.md)).

**The one rule behind the order**: a scheme that is not a demonstration is open to deposits only in an app
release that COMPILES its root's fingerprint (`frontend/src/lib/vss/pins.ts`). Until that release is the
one installed on the depositor's phone, the scheme is listed but the page says it "is not open to reports
in this version yet" (`not-pinned`) and nothing can be filed. So the pin must travel through a pre-release
and a stable before the scheme is announced.

## Roles

| Who | Does |
| --- | --- |
| Owner (administrator) | creates the scheme; sends nothing else |
| Root (the salaried referent) | signs the genesis on her phone, coopts a second referent, compares the fingerprint |
| Lead | runs the pin tool, opens the pin PR, cuts the releases, checks each step |
| Student referents | install the app, join by cooptation |

## The runbook

**The scheme must be created by a release that seals with X-Wing** (1.12.7,
[vss-sealing](protocols/vss-sealing.md)): one made before is refused as `retired-format`.

**0. Before anything (owner, written).** The school's IT department's exemption of `/api/public/vss/` and
`/vss` from the host proxy's access log ([backlog entry](backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)), and the
numbers the referents owe (answer delay, form questions, emergency resources). Neither blocks steps 1 to 6;
both block step 8, the announcement.

**1. Check the estate is ready (lead).** On production, `GET https://canari.emse.fr/api/public/vss/dispositifs`
answers `200` with `[]`. The root has a phone with a screen lock (a phone without one cannot hold the key,
`device-unsecured`), the installed app up to date, and signs in with her MiConnect account.

**2. The administrator creates the scheme (owner).** Admin > Plateforme > "Dispositifs de signalement".
Type the scheme's name, pick the root in the person search (the same field as everywhere), leave
"Démonstration" OFF (the default), press "Créer le dispositif" and confirm: the choice is public and final.
Verify: the panel says the scheme was created. Nothing is listed publicly yet (no first entry).

**3. The root opens it from her phone (root).** Canari app on the phone > the referents' space
(`/vss/referents`): the scheme shows "waiting for you". She opens it, reads the confirmation (name, mode
"real", creator, no recovery key), unlocks with her biometrics or phone code, and signs the genesis. Verify
(lead): `bun tools/vss-pin/pin.mjs list` prints the scheme's id and name: the chain has its first entry.

**4. Cooptation of a second referent, face to face (root and a student referent).** The root MUST add a
second referent before real dossiers: alone she has nobody to re-anchor her phone with after a reinstall.
On the root's phone: Team page > "Ajouter un référent": it shows the INVITATION code. The newcomer (app
installed, signed in) opens `/vss/referents/join`, scans it, then shows their CARD; the root scans it and
signs ("Signer"). Both screens are side by side: this is the verification, the server relays nothing. A card is long and is shown as [several codes in turn](protocols/vss-referent-devices.md#a-card-is-shown-in-parts): keep the camera on the screen until it takes them all. Then
the root confirms the newcomer ("confirmed" referents count for the two-person acts). Repeat per student
referent; each new one can also be coopted by any referent in post. Verify: the Team page of both phones
lists both people and the history shows the act. **Every referent coopted must run the release that carries
this change** (the activity switch is on by default from it; an older build draws a switch that looks off).

**5. Read the code on the root's phone (root + lead, together or on a call).** Team page of the root,
section "Code de vérification": the SHORT form, `N · aaaaa bbbbb ccccc ddddd / eeeee fffff ggggg hhhhh` (the
checkpoint length N, then 20 hex digits of the genesis and of the checkpoint, 80 bits each). Choose the checkpoint: the pin covers the chain up to the length shown, so take it AFTER
step 4 (a longer checkpoint bounds a rollback better), then stop adding referents until the pin is
compiled (more entries after the checkpoint are fine, they are checked as a continuation).

**6. The root's code is typed into the tool (lead).** The lead does NOT run `show` first: that would put the
code on the lead's screen to copy, which is the tool attesting to itself. The root reads the code from HER
phone (the length N is the first number), the lead types it as it is read. The server cannot vouch for itself,
so the tool takes HER words, not the served chain, as the check: `write` refuses unless the code it is given
equals the one it computes, and it never prints that code, refused or written (`decideWrite`, tested):

```sh
bun tools/vss-pin/pin.mjs write <id> --length <N> --root-reads "<the code she read>"
cd frontend && bun run format
```

If it refuses, STOP: the chain served is not the one she signed (or the code was misheard: ask her to read
it again, once). `show <id> --length N` exists for an audit AFTER the pin is in, never before.

**7. The pin PR and the releases (lead).** One pull request (draft, then ready) holds the change to
`frontend/src/lib/vss/pins.ts` and nothing else; its test (`pinText.test.ts`) checks the shape. It merges,
then a pre-release (`vX.Y.Z-alpha.N`) is cut and read on dev: dev's chain is another scheme, so what dev
proves is only that the app still builds and the demo scheme still works. The stable that ships the pin
goes through the usual gates. Verify after the stable: install it from the stores on a clean phone, open
`/vss`: the scheme takes a deposit instead of "not open yet". Never file a test report on the real scheme:
the check is the first page of the filing, which loads only when the pin matched; leave before sending.

**8. The announcement (owner).** Only once step 0's two items are done and the stable is on both stores.
Add the menu entry for `/vss` in the same breath if it is not already shown. From now on a student referent
joins by step 4 at any time; no release is needed for that.

## Later changes that need a release again

- **A new root** (succession): the pin names the genesis, which does not change: no release.
- **A stolen root key**: a NEW scheme and a new pin, the recovery path of the chain rules.
- **Raising the checkpoint**: `pin.mjs write` with a larger `--length`, a normal PR; it refuses a shorter
  one and another genesis (`withPin`).
- **Another campus**: its own scheme, its own pin, steps 2 to 7 again.

## What the tools are

- `frontend/src/lib/vss/pinText.ts`: the fingerprint of a served chain (SHA-256 of the entry bytes, as the
  core hashes them), its short form, and the edit of `pins.ts`. Tested in `pinText.test.ts`.
- `tools/vss-pin/pin.mjs`: `list`, `show`, `write`. It refuses to write without
  `--root-reads` equal to the computed code, a pin whose genesis differs from the one held, and a `pins.ts` it
  cannot read in full.
- The Team page's "Code de vérification" (every referent sees it; the root uses it). It is drawn only
  when the served chain hashes to the head the phone itself judged.
- `not-pinned` (`scheme.ts`): the depositor of an older app is told the scheme "is not open to reports in
  this version of Canari yet", not that its list "could not be verified".
