# The VSS referents' space

**Split from [vss-reporting](vss-reporting.md) (2026-12-18), which keeps what the scheme is for.** How a
dossier is sealed and how the chain is judged: [vss-dossiers](protocols/vss-dossiers.md); cooptation and
what a referent phone keeps: [vss-referent-devices](protocols/vss-referent-devices.md).

## The screens

`/vss/referents` (the schemes this account serves), `/vss/referents/<id>` (its dossiers),
`.../dossiers/<dossier>`, `.../team`, `.../document`, `/vss/referents/join`. Signed in, phone app only (a PC is planned, [vss-referent-pc](protocols/vss-referent-pc.md));
`isReportingPath` leaves it out. **No preview in the app switcher** while the space is mounted
(`setPrivacyScreen`): `FLAG_SECURE` on Android, an opaque cover laid over the window on iOS before
the switcher's snapshot; every page boot releases it.

- **The door**: the biometric sheet at every entry; the space closes when it is left or the app goes to
  the background, and the key is dropped from the native side. The web app says it opens on a phone.
- **The device key is bound to its owner's presence** (`src-tauri/src/bound_key.rs`, its own path in
  the keystore plugin, reached from Rust alone): Android wraps it under a Keystore key usable for ONE
  operation and only through the sheet (`CryptoObject`, so minting it raises the sheet too); iOS keeps
  ONE Keychain item, `.userPresence` + `WhenPasscodeSetThisDeviceOnly`. No unattended copy exists, so a
  copy of the app's files or a phone unlocked once since boot opens nothing. The Android key lives in
  the TEE, NOT StrongBox (not requested: many phones of the fleet have none). A phone with no screen
  lock (on Android 10 and older, no fingerprint either) can neither hold nor open one, and is told so
  (`device-unsecured`). A new fingerprint does not invalidate it: the phone's code opens it anyway.
  What each answer leads to is ONE pure table (`decide` in `commands/vss.rs`): only the keystore's
  proof that nothing is there mints or shows the lost-key door. Android's `KEY_NOT_WRAPPED` counts as
  that proof here, unlike on the shared path: a bound entry gets a fresh wrapping key and is then
  written behind the sheet, so a wrapping key alone is a write that never finished, holding no secret.
  A space opened before this path (dev test accounts only, the scheme was never enabled) finds nothing
  on it and shows the lost-key door. Nothing reads the earlier shared-path entry; the first bound
  unlock and the wipe DELETE it, its unattended copies included.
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
- **The keystore's refusals are told apart**, by the plugin's typed answers and never by a read
  without the sheet (none exists): only the keystore's own word that nothing is there offers to start
  this phone again (which wipes it); a lockout or a locked keychain says to try later. A key
  the keychain kept across a reinstall is adopted, never overwritten. Its chain memory is gone with the
  app data, so it is anchored again like a newcomer's: a colleague's invitation scanned on
  `/vss/referents/join`. **A root alone has nobody to scan, so a scheme's root coopts a second referent
  before it takes real dossiers** - the same reason there is no recovery key.
- **Names come from the referents**: the document's names are typed by the referent who signs them,
  the profile name the server gives shown beside the field and never put in it; elsewhere a name not
  yet signed is shown as the server's.
- **The team page**: who is in post (root, confirmed), their phones and platforms, confirmations,
  removals (with whom the removed person coopted), succession, leaving, the proposals waiting for a
  second signature, and the journal of every act.
- **A dossier**: the report under the form it was filed with, then the talk. A signed report shows the
  account it claims and the check (`referent/identity.ts`). EVERY phone checks for itself: it asks the
  server for the keys the signing device publishes and checks the signature natively. A recorded verdict
  is never believed over that check: one that disagrees is told, naming who recorded it. The lookups
  leave no trace at rest: nginx serves `/api/mls/devices/<user>/<device>/signature-keys` with no access
  line (on the DECODED path, `.+`), chat-delivery counts keys and names nobody, and the signer's NAME
  comes from `/api/vss/dossiers/<id>/names/<account>` (`signerNameOf`), never from `/api/users`, whose
  access line would name them. The phone's own log says neither: their request lines are debug, which
  the log ring never keeps, and name no id even there (`requestPath.ts`, the 401 renewal included). The
  server cannot check `<account>` against the sealed claim, so a reader of a dossier can ask any
  account's name there, as `/api/users` already allows, unlogged. An ANONYMOUS report makes the phone
  ask both about its own account instead, so the number of requests does not sort the dossiers; a server
  watching live still sees who asks, and asking about oneself IS the decoy (no colleague can stand in:
  the chain names referents by their scheme keys, not by the MLS devices the key route takes).
- **One verdict per dossier, in the notes**: the first phone to see a dossier (on its page, or in the
  scheme's walk, opened or not) records what it saw of the identity as a note: the key that verified the
  signature, none signed, none published (`unlisted`, inconclusive: never shown as a verdict), or "names
  nobody" for an anonymous report. No answer from the server writes nothing. Every dossier gets exactly
  one, in the log the depositor never reads and no push follows, so the server can tell neither a signed
  report nor a verdict from words. It serves once the device is published no more: then the page shows
  that verdict, NAMED, re-checked against the key it recorded. No key published and no verdict, or no
  answer: marked unchecked.
- **The files of a report** are listed by the names the sealed report gives and opened on the phone
  ([vss-attachments](protocols/vss-attachments.md)). "Open" SAVES the decrypted file, in the clear, in
  the device's downloads, outside the key store: the page says so above the files.
- **The team's notes**, under the talk on a dossier's page and marked as never seen by the depositor:
  a second log sealed to the dossier's referents alone ([vss-notes](protocols/vss-notes.md)). The first
  note opens it; opening the page and the scheme's walk do what it owes (a new key after an exclusion
  above all) right after the dossier's own upkeep.
- **A server restored from a backup**: a read that finds entries this phone holds and the server lacks
  hands them back once (`restoreTeamEntries`, `restoreDossierEntries`, `restoreNoteEntries`), then reads
  again; only a loss that persists is told on the screen.
- **A colleague whose account was deleted** is named on the team page: new dossiers stay sealed to them
  until a referent removes them.
- **The document**: the referents' names, the welcome, the emergency contacts, the form (the Canari
  builder offering the report's question types only) and the acknowledgement. It is judged as every
  depositor's app will judge it before it is signed.
- **A removed referent** is told so, and wipes this phone's key and memory in one gesture.

## Bench reading 2026-12-19

The presence-bound key path (#5048) read on `1.12.0-alpha.1`, on the dev estate, test account Alpha.

| Step | Mi 9T (Android 16, PIN only) | iPhone 12 (TestFlight `101200001`, passcode, no Face ID enrolled) |
| --- | --- | --- |
| No screen lock | PASS: `device-unsecured`, nothing written | PASS: `device-unsecured` (the phone had no passcode) |
| First entry mints | PASS: the sheet raised on the write; cancelled, nothing kept; next entry minted cleanly | PASS: minted with no sheet |
| Entry reads the key | PASS: the PIN opens, same device id | PASS: the passcode sheet stands in for Face ID |
| Sheet cancelled | PASS (above) | PASS: the door stays shut with no error; the next entry opens |
| Lock removed, then set again | PASS: the alias is gone, `Gone`, the lost-key door | NOT READ: turning the passcode off needs the owner's Apple Account password |
| App reinstalled | - | PASS: the sheet rose at entry, so the probe saw the item, and the key was ADOPTED, not minted again (the review's blocker, observed fixed) |
| A new fingerprint | NOT READ: enrolling one needs a finger on the sensor | - |
| Log | PASS: no `storeBoundKey failed` | PASS |

- **Android 16 deletes the auth-bound alias outright** when the screen lock goes, so `Gone` comes from
  the missing alias, not from `KeyPermanentlyInvalidatedException`; both lead to the same door.
- **Unread**: Android 9-10 (no such phone on the bench), and the two cells above.
- A demonstration scheme was opened on dev by the root on the Mi 9T, its genesis signed with the bound
  key; its id is in the private dev-writes allowlist.

## Notifications

A referent may be told, by a push, that something happened in a dossier they read (owner, 2026-12-19, opt-in then;
**ON until switched off since 2026-12-23**, where principle 3 gives way knowingly: being a referent is a role
accepted face to face and the notice names nothing,
[decision](decisions/2026-12-23/vss-the-first-real-scheme.md)). It is **neutral** and **push only**:

- **One switch, ON by default since 2026-12-23** (it was opt-in): category `referent_activity` (a plain opt-out category since; it was one like
  `booking_managers`, floor `1.12.0`), switched on the referents' home page (`/vss/referents`) and
  NOWHERE in the general notification settings, which name nothing of the scheme
  (`SWITCHED_ELSEWHERE_CATEGORIES`). The category id lives server side and in the store; it is in no
  payload. No bell row is ever written.
- **The words**: title "Nouvelle activité" / "New activity", body "Ouvrez l'app pour la voir." / "Open
  the app to see it." (a title "Canari" would be a translated literal the native strings guard refuses),
  no actor, no fragment, composed by the device from the content key `social_quiet_activity`. The deep
  link is the typed target `activity` (`fr.emse.canari://activity`), resolved by the app to
  `/vss/referents`. No payload field carries "vss", "report" or "referent" (`push-content.spec.ts`
  asserts it), because a lock screen, FCM and APNs all read it.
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
- **Untraced on the way out**: the push carries `untraced`, which chat-delivery reads and drops
  (`utils/untraced-push.ts`): no line when it works, no envelope wake (an envelope row has a time), no
  device stamped `lastPushSentAt`. A FAILURE is still a line, by its code alone, and a line has its
  time. It is counted in the day's tally with every other push of its kind. Google and Apple still see
  a push reach a phone, and since only referents ever receive `social_quiet_activity`, they can tell
  which devices are a scheme's referents.
