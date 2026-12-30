# VSS security model - the audit page (2026-12-23)

**What this is**: the whole security model of Canari's VSS reporting scheme and the referents' space,
written for an AUDITOR (owner, 2026-12-23: *"Pense a decrire dans la documentation le fonctionnement de tout ce
qui est securite pour la partie Referents/VSS, ca pourra servir en audit si jamais"*). It synthesises and
links; it never replaces the specifications, which stay the only copy of HOW each thing works. Each claim
names the file or the decision that makes it true. Where code and docs disagree, the disagreement is listed
in [changes and inconsistencies](vss-security/changes-and-inconsistencies.md), never silently resolved.

Pages of this model: this page (scope, actors, threats), [mechanisms](vss-security/mechanisms.md),
[the data inventory](vss-security/data-inventory.md), [operations and how to verify](vss-security/operations-and-verification.md),
[changes and inconsistencies](vss-security/changes-and-inconsistencies.md). Charter: principle 1 (your messages are
yours), then 4, 6 and 7 ([principes](../principes.md)); the framing decision is
[2026-12-15](decisions/2026-12-15/the-vss-reporting-scheme-framing.md).

## What is shipped and what is only decided

| Part | State | Where |
| --- | --- | --- |
| Sealed dossiers, referent chain, anonymous path, referents' space on phones, attachments, notes, life cycle | **Built and merged**, switch `VSS_ENABLED` ON in production from 1.12.1, no real scheme (an administrator may create demonstration schemes, marked by a banner) | [vss-reporting](vss-reporting.md), [vss-dossiers](protocols/vss-dossiers.md) |
| First real scheme: runbook, fingerprint screen, pin tool, "notified of new activity" ON by default, plain-language texts | **Built and merged (#5225, 2026-12-23).** No real scheme exists yet: it waits on the owner's steps (the host's access-log exemption, creating the scheme, shipping its pin) | [vss-first-scheme](vss-first-scheme.md), [decision](decisions/2026-12-23/vss-the-first-real-scheme.md) |
| Referents on a PC (a web device that reads and works, never governs) | **Design merged (#5224, 2026-12-23); slices 0 to 3 and 5 built in 1.12.3, slice 4 (the pairing gesture and the web opening) NOT built** | [vss-referent-pc](protocols/vss-referent-pc.md), [slices](protocols/vss-referent-pc-slices.md), [decision](decisions/2026-12-23/vss-referents-on-a-pc.md) |
| Depositor-side detection of a cut-off log (a shorter or forked log served to a page that already saw more) | **Built (2026-12-29), within one visit**; nothing is kept between visits, by owner decision | [anonymous path](protocols/vss-dossiers-anonymous-path.md#the-depositors-page-notices-a-cut-off-log), [backlog entry](backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks) |

Until the web opening of #5224 (slice 4) ships, **the referents' space opens in the phone apps only and refuses the web** (code:
`frontend/src/lib/vss/referent/native.ts` throws `phone-only` outside Tauri; the layout shows that door).
No real scheme exists and `SCHEME_PINS` is empty (`frontend/src/lib/vss/pins.ts`, read 2026-12-29): only a
demonstration scheme accepts deposits, until the owner ships the first pin in an app release.

## Scope and assets

A **dispositif** (scheme) is one reporting scheme with its referents, form and dossiers. The model covers
the depositor's pages (`/vss`, `/vss/<id>`, `/vss/follow-up`), the referents' space (`/vss/referents`), the
server routes `/api/public/vss/` and `/api/vss/`, and the native key store.

| Asset | Sensitivity | Protected by |
| --- | --- | --- |
| The testimony (answers of the form) and the chat | Highest | A per-dossier key sealed only to the named referents; ciphertext on the server |
| Attachments | Highest | Per-file AES-256-GCM key inside the sealed report; padded chunks ([vss-attachments](protocols/vss-attachments.md)) |
| The depositor's identity (identified mode) | High | A signature inside the sealed report; an anonymous deposit stores no account link |
| The depositor's follow-up code | High | Never sent, never stored by the server (only the hash of a derived token) |
| Referent identities and who reads which dossier | Medium | Signed chain lists referents by opaque account id; the reader set per dossier is visible to the server |
| The referents' private notes and tags | High | A second sealed log, never sealed to the depositor |
| The referent chain (who may read) | Integrity-critical | Signed entries, verified by every app, pinned in app releases |
| Referent device secrets | Integrity-critical | Hardware-backed key released only behind biometrics ([mechanisms](vss-security/mechanisms.md#device-keys)) |

## Actors and trust

| Actor | Trusted with | NOT trusted with |
| --- | --- | --- |
| **Depositor** (anonymous or identified) | Their own dossier, through the follow-up code | Anything about other dossiers |
| **Referent** | Reading the dossiers sealed to their device, answering, handing over | Acting alone on the team (strong acts need the root or two confirmed referents) |
| **Root** (the salaried referent) | Confirming referents, succession, being a reader of every dossier | Being excluded by a depositor; it also cannot leave without a handover |
| **Canari administrator** | Creating a scheme and naming its root, in public | Reading anything, joining the team, changing the root (`POST /api/vss/dispositifs` is the only admin route, `GlobalAdminGuard`) |
| **Canari operator / the server** | Storing ciphertext, serving the chain, enforcing sizes and weeks | The content, the referent list (verified by apps), who a depositor is. Treated as an ADVERSARY by design ([vss-dossiers](protocols/vss-dossiers.md), "The adversaries") |
| **Hosting layer (managed outside the repository)** | Running the machine and its reverse proxy | Content. It can see network metadata of requests, and any host-level network monitoring may too: see the open gap below |
| Google and Apple (push) | Delivering neutral pushes | Content (the payload carries none) |

## Threat model

### Defended

1. **A curious or compromised server, operator or database**: reads ciphertext and bounded metadata only
   ([data inventory](vss-security/data-inventory.md)); cannot slip in a referent key (the chain is signed, verified
   and pinned), cannot forge or alter a message (signed log), cannot make a depositor seal to it
   ([mechanisms](vss-security/mechanisms.md#the-referent-chain)). Adversary list: `protocols/vss-dossiers.md`.
2. **A stolen or copied phone**: the device secret opens only behind the owner's presence, one operation at
   a time; the space closes on leaving or backgrounding; a removed device is cut off from new keys by a rekey.
3. **A departing referent**: removal rekeys every dossier before anything else is written; the removed
   phone wipes itself on its next open; an excluded account stays excluded across returns and successions.
4. **A single malicious referent**: cannot add a device in a colleague's name, remove a colleague or take the
   root alone (strong acts), and cannot make a puppet count as a second signature.
5. **Coercion of the depositor to erase**: withdraw is immediate and erases nothing; erase is deferred and
   cancellable from any device with the code ([life cycle](protocols/vss-life-cycle.md)).
6. **A flood of reports**: a price that rises with the flood, a per-hour wall, per-writer shares in each log.
7. **Traces at rest, and no address kept for an anonymous deposit in Canari's own services**: no access line from Canari's own nginx for these routes, weeks instead of times, no
   address, no cookie, debug-only app logging that hides every `/vss` path.

### NOT defended, stated plainly

Each line names who accepted it and when, or says that no decision exists.

| Not defended | Accepted by, date | Source |
| --- | --- | --- |
| A referent's phone that is compromised, or lost unlocked | Design, owner 2026-12-15 | [vss-reporting](vss-reporting.md#what-we-promise-and-what-we-do-not) |
| What a referent has already read (removal stops what comes next) | Design, owner 2026-12-15 | same |
| **The WEB version, depositor side**: its JavaScript comes from the server, so a compromised server could serve a trapped page; the page says so and the installed app is advised | Design, owner 2026-12-15 | same, [anonymous path](protocols/vss-dossiers-anonymous-path.md) |
| A malicious app update (the code is public, the builds are trusted) | Design, owner 2026-12-15 | [vss-reporting](vss-reporting.md#what-we-promise-and-what-we-do-not) |
| **No recovery key**: if every referent leaves with no handover the dossiers are lost for ever | Owner 2026-12-15, told to every referent | framing decision |
| No forward secrecy inside a dossier (referents keep readable history for years) | Design v3, 2026-12-17 | [vss-dossiers](protocols/vss-dossiers.md#why-a-dossier-is-not-an-mls-group) |
| A server watching LIVE sees who asks for a signer's keys and name, and can match an anonymous request with the same phone's other traffic | Documented, no dated owner line | [anonymous path](protocols/vss-dossiers-anonymous-path.md#what-the-server-still-learns) |
| A missing TAIL of a log is detected by the depositor's page only against what that page saw in the same visit; nothing is kept on the device between visits, so a cut seen on a later visit is not (a hole inside is always detected) | Owner 2026-12-29 (detection within a visit, nothing kept on the device) | [anonymous path](protocols/vss-dossiers-anonymous-path.md#the-depositors-page-notices-a-cut-off-log) |
| A signed (identified) report holds against other users, not against a server that publishes a false MLS device key | Design | [vss-dossiers](protocols/vss-dossiers.md), "Identified mode" |
| Google and Apple see that a push reached a referent's phone | Documented | [referents' space](vss-referents-space.md#notifications) |
| A decrypted attachment saved by "Open" sits in the clear in the downloads; a PDF's or video's own metadata is not stripped | Documented, the page tells the user | [vss-attachments](protocols/vss-attachments.md) |
| A flood that pays the proof of work can fill the 4 GiB attachment cap (reports still pass) | Documented | same |
| A deleted account stays in post (and in the signed chain) until a referent removes it | Documented | [anonymous path](protocols/vss-dossiers-anonymous-path.md#where-each-part-lives) |
| An erase reaches the live database only; nightly backups keep the row for their rotation (14 days by policy, up to about 16 in practice) | Register C42 | [register](compliance/register-of-processing.md) |
| The depositor's browser history keeps the page address (a private window is advised on a shared computer) | Stated in the privacy policy and the depositor's pages | `frontend/src/routes/legal/privacy/+page.svelte`, message `vss_privacy_device` |
| What an anonymous report says can still let somebody recognise its author (content-based re-identification) | Stated in the privacy policy and the depositor's pages | message `vss_privacy_anonymous` |
| The depositor's own network can keep their address | Stated in the privacy policy | `frontend/src/routes/legal/privacy/+page.svelte` |

**Known open gap (documented and pending, not an accepted risk)**: the reverse proxy of the hosting layer, managed outside
this repository, writes an access line (address, time, path) for `/api/public/vss/` and `/vss`, and any host-level network monitoring may see the same metadata. A written request
to exempt these paths is pending, owed before the first real scheme ([backlog entry](backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks)).
Until it is granted the promise "no address kept for an anonymous deposit" holds for Canari's own services and not
for that layer. The first-scheme runbook (#5225) makes the request its step 0 and blocks the announcement on it.

**Decided, partly built, and accepting more risk** (owner, 2026-12-23; #5224, slices 0 to 3 and 5 built, the gesture and the web opening not):
the referents' space on a PC. It adds a web device that reads and works but never governs (every chain
entry it signs is void), admitted by a new entry type 12 scanned from the referent's phone. The owner accepted,
each with safeguards: (1) the PC page is served by the server, so a trapped page could take what an open
space holds; (2) a fake "add this computer" QR, a permanent reader until removed, bounded by a notice to every
other device and colleague; (3) synced passkeys (a biometric synced in an Apple or Google account); (4) a
copied PC key reading later dossiers for as long as the PC stays in the team, with no alert, mitigated by
re-pairing. A lost phone is re-added by a colleague, never by the PC; no recovery code and no escrow. Detail:
[vss-referent-pc](protocols/vss-referent-pc.md) and its [decision](decisions/2026-12-23/vss-referents-on-a-pc.md).
