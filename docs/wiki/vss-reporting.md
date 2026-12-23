# VSS reporting - the HVSSD scheme hosted in Canari (design, 2026-12-15)

**Status: designed with the owner on 2026-12-15; slices 1 (core and server), 2 (the
depositor's pages), 3a and 3b (the referents' space) built; `VSS_ENABLED` is ON in production from 1.12.1,
with no scheme ([decision](decisions/2026-12-19/vss-switched-on-in-production-without-a-scheme.md)). How it is sealed:
[vss-dossiers](protocols/vss-dossiers.md) (2026-12-17), which replaced "one MLS group per dossier".** Entry
[vss-reporting-scheme](backlog.d/vss-reporting-scheme.md); decisions
[2026-12-15](decisions/2026-12-15/the-vss-reporting-scheme-framing.md); 2026-12-19, the depositor's
[tracking code is never kept on the phone](decisions/2026-12-19/vss-the-tracking-code-is-never-kept-on-the-phone.md),
[the signing hint is the short one](decisions/2026-12-19/vss-the-signing-hint-is-the-short-one.md) and
[the referent's opening confirmation stays as written](decisions/2026-12-19/vss-the-creator-name-stays-as-written.md).

A student association runs a scheme for reporting sexist and sexual violence, harassment and
discrimination (VSS / HVSSD). Today it is a hosted web form: the form vendor, the account that owns
the sheet and anyone it is shared with read every testimony, nobody can follow up anonymously, and
handing the scheme to the next team means handing over a spreadsheet. This page is how Canari hosts
it instead.

**Charter**: principle 1 first ([principes](../principes.md), "vos messages sont à vous") - a
testimony is the most sensitive thing the platform will ever carry, so nobody outside the named
referents reads it, the platform's administrators and servers included. Principle 6 (kindness:
everyone can report, moderation stays human) and principle 4 (no third party: no form vendor, no
captcha service).

**This is NOT moderation.** `content_reports` ([moderation-and-blocking](moderation-and-blocking.md))
is read by moderators and administrators. A VSS dossier has its own store, its own readers and its
own rules; no admin screen lists it and no platform role grants access to it.

---

## What we promise, and what we do not

The promise, stated the same way in the app and to the referents: **a breach of the server reveals
no testimony.** The server holds ciphertext and the minimum metadata below.

What it does NOT cover, stated as plainly:

- a referent's phone that is compromised, or lost unlocked;
- what a referent has already read (removing them stops what comes next, never what they saw);
- the WEB version, with or without an account: its JavaScript is served by the server, so a compromised
  server could serve a trapped page. The installed app does not have this weakness, and the page says
  so. Referents therefore use the installed app only;
- a malicious app update (the code is public, the builds are still trusted);
- what the network in front of Canari logs: Canari keeps no address for an anonymous deposit, but the
  school's network and its firewall may keep theirs.

## Dispositifs - the unit of everything

The steps from creating the first real one to opening it: [vss-first-scheme](vss-first-scheme.md).

A **dispositif** is one reporting scheme: its referent chain, its form, its emergency resources, its
acknowledgement text and its dossiers. The model is multi-dispositif from the start; ONE is created,
for the student association of the Saint-Etienne campus. Another campus gets its own without a
migration.

- A Canari administrator CREATES a dispositif and designates its root (the salaried referent), in
  public: every depositor sees "created by X, root Y". The administrator is never a member, and
  can never change the root afterwards. The dispositif opens to REAL deposits with the app release that
  carries its root's fingerprint ([why](protocols/vss-dossiers.md#the-referent-chain)); until then only
  a dispositif marked demonstration accepts any.
- **Anyone may deposit with any dispositif** (an account of any campus, or no account). The depositor
  CHOOSES the dispositif; the app may preselect from the profile's campus ON THE DEVICE. The server is
  never asked to route from the profile, since that would teach it something about an anonymous
  depositor.

## The referent chain - the list the depositor's app can trust

The weak point of any "encrypted to the referents" design is the LIST of referents: a server that
answers "here are the referents' keys" can slip its own key in and receive every new testimony. So
the roster is a **signed chain**, verified by the app, never taken from the server on trust.

- **Root**: the salaried referent of the association (a MiConnect account; continuity across years,
  since student referents change every year).
- **Cooptation**: only a referent in post adds another, face to face: the two screens show the same
  fingerprint before it is signed, since the server relays the newcomer's keys. Each addition and removal is a signed entry;
  the whole journal is visible to every referent.
- **Two-person acts**: adding a device for somebody else (the lost phone), removing a referent and
  replacing the root take the root, or TWO referents the root has confirmed. One person alone can never
  take the scheme over or act in another's name. Every act is a journal entry.
- **Root succession**: the root signs its successor before leaving, else two confirmed referents do.
- **No recovery key.** If every referent leaves without a handover, the dossiers are unreadable
  forever. This is accepted (owner) and told to every referent when they take the role.

## Deposit - anonymous or identified, chosen each time

Every entry of a dossier is signed by its author's key; the mode decides what that key proves.

| | Anonymous | Identified |
| --- | --- | --- |
| Signing key | derived from the follow-up code, for this dossier alone | the same, endorsed by the account's Canari device key |
| What the signature proves | the same (unnamed) person wrote every message of the dossier, and the server altered nothing | it is this account - no other user can deposit in their name |
| Transport | an UNAUTHENTICATED channel, even from the signed-in app (the app's realtime link is bound to the account and would link the two); no IP kept on these routes | the same one: the server is not told that the report is signed |
| Coming back | a secret **follow-up code** | the same code, also kept on the device if they wish |
| Dossier date stored | its WEEK only (as anonymous forms, [forms](frontend/modules/forms.md#an-anonymous-answer-keeps-only-its-week-2026-11-22)) | the same |

Identified mode warns the depositor that the proof is strong, an export included.

**Recipients.** Before sending, the depositor sees the referents' names (all ticked) and may untick
any - the accused may be a referent or close to one. The salaried referent cannot be unticked, so a
dossier always has a reader; one that nobody would read is refused. An excluded referent is never added to that dossier, ever,
even if they become the salaried referent. Excluding a NEWCOMER later protects only what comes next: they received the past on
arrival, and the deposit screen says so.

**People without an account** deposit from a public web page. Spam is held off by a browser
proof-of-work whose price rises when reports pour in, never by IP and never by a third-party captcha.

## The form

The form builder of Canari ([forms](frontend/modules/forms.md)) is reused for its EDITOR and its
fill pieces (`FormQuestion`, `fillAnswers`, `answerBounds`), not for its storage: a Canari form's
answers are read by the server (it validates them, evaluates conditions, writes the XLSX), and an
anonymous form hides who answered, not what. Here:

- answers are serialised and encrypted on the device, in the dossier's first entry; the server checks
  only size. Required questions and conditions are checked by the app;
- a file question encrypts on the device as messaging media does (client-generated CEK), through its own
  upload routes, since the messaging's name the account; never the forms' file store; photo metadata
  (GPS) is stripped before upload;
- removed options: payment, cotisation, price grid, audience conditions on the profile, prefilled
  account fields, server-side export;
- the form definition, the emergency resources and the acknowledgement text are editable by any
  referent and **signed by the chain**: a server could otherwise add "your name?" to an anonymous
  form. A dossier keeps the version it was filed under.

The deposit screen opens with **emergency resources** (emergency numbers, the school's unit, the
doctor), editable by the referents, and says that a deposit does not replace an emergency.

## The dossier, and its chat

Each dossier has its own key, held by the depositor and the referents they kept. Its first entry is
the encrypted form; after it, a **chat** in both directions, the depositor anonymous or not, every
referent under their own name (signed with their real identity, so the depositor knows a referent
answers). The automatic **acknowledgement** is the
referents' signed text, shown by the depositor's own app next to the follow-up code, which is never
sent to anybody.

**States**, seen by the depositor and the referents: received, taken in charge (naming the
referent), closed, withdrawn. The planned destruction date is shown from closure.

**Cross-checking.** Referents may tag a dossier (for example with the person accused). Tags live in a
separate log sealed to the referents alone and matched by the app, never by the server; the depositor
cannot see that they exist. This is what "keep it in case it serves later" is really for.

## Handover - per dossier, in one gesture

The server cannot decrypt, so the transfer is done by a referent's app. Adding a referent is one
button; underneath, the app walks every dossier it can read and seals its keys to the newcomer, who
then reads the whole of it. It resumes after an interruption: a dossier still owed is one whose log does not
admit the newcomer.

- The newcomer receives every dossier, open and archived, **except those where the depositor
  excluded them**; each dossier's chat shows "X joined the team", and the depositor may exclude X.
- A referent who loses their only phone goes through the same handover; there is no back door.
- Removing a referent changes the key of every dossier before anything more is written in it, and wipes the local VSS data; what they read
  cannot be taken back.

## Life of a dossier

**Built (slice 4, 2026-12-19, [decision](decisions/2026-12-19/vss-the-life-cycle-of-a-dossier.md)).**
Where a dossier stands is read from its SIGNED log, by the core on every phone and by the server's second
copy of the same rules in the same transaction; the server keeps only the weeks it needs to act
(`vss_dossiers`: `state`, `closedWeek`, `retentionYears`, `destroyWeek`, `eraseDueWeek`, `reminded`,
[protocol](protocols/vss-dossiers.md)).

- **States**: received, taken in charge (by a referent), closed, withdrawn. A referent takes charge,
  closes (the retention in years goes in the entry), reopens, or extends the retention (only upward,
  never past 30 years); the depositor withdraws. Messages are never refused by a state: a person must be
  able to write to the referents whatever the state, and a withdrawn dossier stays readable.
- **Retention**: a closed OR WITHDRAWN dossier is destroyed N years after its closure or its withdrawal,
  N being the `retentionYears` (default 5, 1 to 30) of the form version the dossier was FILED under (never
  the scheme's later one), changeable per scheme and extendable per dossier by an entry recorded in it. A
  closure can only keep a dossier longer than that form promised: the server refuses a shorter one. The
  destruction week is the first Monday on or after the end of the closure (or withdrawal) week plus N
  calendar years: deadlines are rounded LATER, never sooner. A dossier left `received` for ever is not
  destroyed (the reminder is the answer). The machine destroys from the dossier's durable state alone
  ([the sweep](#the-sweep-and-the-reminder)).
- **Withdraw and erase are two gestures** (a depositor may be pressured to erase): WITHDRAW is
  immediate (the referents stop acting) and erases nothing; ERASE takes effect after the scheme's
  `eraseDelayDays` (default 14, 1 to 365), is announced in the acknowledgement and on the erase button,
  and is cancellable from any device with the code. The referents see an erase request in the talk so
  they can write to the person first. An erase may be asked from any state, a closed dossier included.
- **Leaving Canari**: an export (PDF) only with the depositor's explicit consent (a `consent` entry,
  given from the follow-up page, one consent for ONE export, withdrawable). The PDF is drawn ON THE
  REFERENT'S PHONE (`exportPdf.ts`), attachments listed and never included, a neutral file name; the
  referent's phone then appends an `export-record` entry (refused without an open consent), which closes
  that consent.

### The sweep and the reminder

`VssLifeScheduler` runs the sweep daily (`@Cron('15 4 * * *')`). A dossier is deleted only when an
ALLOWLIST of durable state says so (`deletableIn`): its erase is due, or it is closed and its destruction
week is past. The candidates are read loosely, re-judged by that predicate, and deleted by a
compare-and-delete in one statement (a cancel racing the sweep wins). Each dossier is its own
`try/catch`; an error is logged by CODE only, with no dossier, scheme or path in the line, and the sweep
goes on. The same sweep sends ONE neutral push to the scheme's root for a dossier still `received` two
weeks after it was opened, setting `reminded` in the same transaction, through the existing
`referent_activity` path: at most once, whatever the retries.

## Referents' side

- The VSS space asks for an unlock (biometrics or code) at EVERY entry, even inside an open Canari;
  no preview in the app switcher; local wipe when the role is removed.
- Notifications carry no content ("New dossier", "New message"), to the dossier's referents only. A
  dossier left in "received" triggers ONE reminder to the salaried referent, decided from the
  dossier's state, never from a timer's guess.

## Depositor's notifications

Opt-in and neutral ("New reply", nothing about VSS on a locked screen). **An identified depositor gets a
push. An anonymous one gets none**: a push address is the account's phone, so keeping it beside the
dossier would name them. Their app checks their dossiers when that page is opened, and shows the new reply
there. Without an account: the depositor comes back with the code.

## Entry point, and the demonstration

- Once open: one entry in the main menu only.
- The demonstration runs in production, unadvertised: reachable by direct URL only, a
  "demonstration, do not deposit a real testimony" banner, and fictional test accounts as referents.
- Behind a deploy switch (modelled on `CANAQUIZ_ENABLED`: an env-manifest row and compose, every route
  404 when off) named `VSS_ENABLED`, ON on both estates since 1.12.1, with no scheme in production until
  an administrator creates one ([decision](decisions/2026-12-19/vss-switched-on-in-production-without-a-scheme.md)).
  The same guard (`VssEnabledGuard`) answers a 404 on any name but `FRONTEND_URL`'s host.
- MLS and crypto slices get the deep review before they are marked ready.

## The depositor's pages

`/vss` (the schemes; it opens the only one there is), `/vss/<id>` (filing) and `/vss/follow-up` (coming back
with the code). By address only: no menu entry leads there yet.

- **Nobody is asked who they are there.** `isReportingPath` (`utils/internalPath.ts`) is the one predicate: no
  session check, no unlock, no navigation around the page. Leaving it starts the usual sign-in.
- **Filing goes** welcome and emergency contacts, form, readers, code, receipt. The code is drawn and kept
  BEFORE anything is sent: after, a lost answer would leave a report nobody's code opens. Nothing is
  written on the device, so leaving asks first.
- **The referents changing meanwhile is shown, never absorbed**: the server refuses, the page
  goes back to the list (to the form when its questions changed), and only the depositor sends again.
  Somebody kept out stays so after leaving; one who became the salaried referent no longer can be, and
  the page says it. On an open report the list shows everybody the NEXT entry would be sealed to, and an
  entry about to reach one more is stopped and shown. A referent with no signed name yet is marked.
- **The server's word is never enough.** A report, a message, an exclusion or a new code counts once it is
  read back from the log. A lost answer or a 5xx leaves a DOUBT that only an answer about that very entry
  lifts: meanwhile the same sealed report is sent again, and both codes are kept. The page says so.
- **Signing with one's Canari identity** goes through the same anonymous route; the signature is inside
  the seal. It needs an open session in the app, else the choice says how to get one. If the session closes
  before sending, nothing leaves until the page has said that the report is now anonymous.
- **What is new is read when the page comes back to the front, or on demand.** No timer: a steady beat
  would draw somebody sitting at that page.
- **The referents' texts load nothing.** A picture, HTML or a mention in the signed document is refused
  (`lib/vss/prose.ts`): one referent alone could otherwise learn the address, or the account, of every visitor.
- **The form takes** short and long texts, single and multiple choices, lists, scales and text blocks.

## The referents' space

The screens, the door, joining face to face, the handover walk, and how an act is written and settled:
[vss-referents-space](vss-referents-space.md).

## Open

- **Numbers owed by the referents**: the answer delay stated in the acknowledgement, the form's
  questions, the emergency resources list. None blocks the demo. (Retention and erase delay are decided
  and changeable per scheme: 5 years, 14 days.)

## Slices (planned)

1. Core and server: the sealing and chain rules, dispositifs, the unauthenticated routes,
   proof-of-work, the switch.
2. Depositor: the form, the deposit, the follow-up code, the chat.
3. Referents, in two parts. **3a (built)**: the locked space, the team and its acts, cooptation face to
   face, reading and answering, the handover walk, the signed document, the administrator's creation.
   **3b**: the private tags (the notes log), the CHECK of a signed report, the neutral notifications,
   attachments, no preview in the app switcher, the deleted colleague's notice, and handing back the
   entries a restored server lost.
4. (BUILT, 2026-12-19) Life cycle: the states (received, taken in charge, closed, withdrawn) and the one reminder they
   decide, retention, deferred erase, consented export. The states moved here from 3 (2026-12-18): the
   protocol already carried them with the life cycle, and the reminder is read from them.
