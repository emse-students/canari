# The VSS referents' space

**Split from [vss-reporting](vss-reporting.md) (2026-12-18), which keeps what the scheme is for.** How a
dossier is sealed and how the chain is judged: [vss-dossiers](protocols/vss-dossiers.md); cooptation and
what a referent phone keeps: [vss-referent-devices](protocols/vss-referent-devices.md).

## The screens

`/vss/referents` (the schemes this account serves), `/vss/referents/<id>` (its dossiers),
`.../dossiers/<dossier>`, `.../team`, `.../document`, `/vss/referents/join`. Signed in, phone app only;
`isReportingPath` leaves it out.

- **The door**: the biometric sheet at every entry; the space closes when it is left or the app goes to
  the background, and the key is dropped from the native side. The web app says it opens on a phone.
- **Opening a scheme**: an administrator creates it from the platform page (name, root, demonstration);
  the root then opens it from their phone, which signs the first entry. The confirmation says that no
  recovery key exists.
- **Joining, face to face**: the newcomer scans the INVITATION on a referent's screen (the scheme and
  the chain head that phone holds), then shows their CARD, which the referent scans and signs. The
  same two codes add one's own second phone, or a colleague's lost phone (root alone, else proposed and
  approved by a second confirmed referent). Nothing of either passes through the server.
- **Opening a scheme's page does the work its logs owe from this phone**: a new key where a referent
  left, the past handed to each newcomer, a faulty seal told. That walk IS the handover, and it resumes
  after an interruption because what is owed is read from the logs.
- **One act at a time, and an act counts once it is IN the log** (`space.svelte.ts`, `append`): a yes
  with the entry missing from the log read back is `dropped`; a lost answer keeps the act whole (its
  bytes, and the document of a `publish-form`) and nothing new is written until it is settled, by
  sending the same bytes again - written anew only if somebody else took its place. The doubts outlive
  the page, so coming back never re-encrypts a message that may have landed. A log that still owes the
  very act just written stops the walk (`stuck`) rather than writing it for ever.
- **The keystore's refusals are told apart**: only the keystore's own word that nothing is there offers
  to start this phone again (which wipes it); a lockout or a locked keychain says to try later. A key
  the keychain kept across a reinstall is adopted, never overwritten. Its chain memory is gone with the app
  data, so it is anchored again like a newcomer's: a colleague's invitation scanned on
  `/vss/referents/join`. **A root alone has nobody to scan, so a scheme's root coopts a second
  referent before it takes real dossiers** - the same reason there is no recovery key.
- **Names come from the referents**: the document's names are typed by the referent who signs them,
  the profile name the server gives shown beside the field and never put in it; elsewhere a name not
  yet signed is shown as the server's.
- **The team page**: who is in post (root, confirmed), their phones and platforms, confirmations,
  removals (with whom the removed person coopted), succession, leaving, the proposals waiting for a
  second signature, and the journal of every act.
- **A dossier**: the report under the form it was filed with, then the talk. A signed report shows the
  account it claims, marked NOT YET CHECKED (slice 3b).
- **The document**: the referents' names, the welcome, the emergency contacts, the form (the Canari
  builder offering the report's question types only) and the acknowledgement. It is judged as every
  depositor's app will judge it before it is signed.
- **A removed referent** is told so, and wipes this phone's key and memory in one gesture.

## Notifications

A referent may be told, by a push, that something happened in a dossier they read (owner, 2026-12-19;
charter principle 3, a notification is something the reader asks for). It is **opt-in**, **neutral**
and **push only**:

- **One switch, off by default**: category `referent_activity` (an opt-in category like
  `booking_managers`, floor `1.12.0`), switched on the referents' home page (`/vss/referents`) and
  NOWHERE in the general notification settings, which name nothing of the scheme
  (`SWITCHED_ELSEWHERE_CATEGORIES`). The category id lives server side and in the store; it is in no
  payload. No bell row is ever written.
- **The words**: title "Canari", body "Nouvelle activité" / "New activity", no actor, no fragment,
  composed by the device from the content key `social_quiet_activity`. The deep link is the typed
  target `activity` (`fr.emse.canari://activity`), resolved by the app to `/vss/referents`. No
  payload field carries "vss", "report" or "referent" (`push-content.spec.ts` asserts it), because a
  lock screen, FCM and APNs all read it.
- **When**: after the transaction commits, for an entry whose kind is `open` (a new deposit) or
  `message` (a depositor's or a referent's). Never for a restore (`restoreChain`, `restoreDossier`),
  an admission, an exclusion, a rekey or a new code, and not for a duplicate already stored.
- **Who**: the accounts of the dossier's reader devices (depositor excluded) at the chain's present
  length, once each, minus the referent who wrote, filtered by `recipientsOptedIn`
  (`vss-activity.ts`, `activityRecipients`).
- **Failure**: the push is fired after the commit and never awaited by the request, so a push can
  neither fail a write nor make a depositor's request slower for having referents. A failure is
  logged by its name alone; nothing is logged when it works (a log line has a time, a dossier has
  only a week).
