# Store listings: texts, screenshots and the pipeline that refreshes them

Status: DESIGN (2026-10-09), texts redrafted 2026-10-22 and again 2026-11-09 (section 8). Nothing here has been uploaded;
the measured parts (API reach, current texts, sizes) are facts, the pipeline is a plan. Release notes live in
[store/README.md](../../store/README.md); this page owns the REST of what the two stores show.

## 1. What the credentials can do (measured 2026-10-09, read-only)

**Google Play** - the service account of [play-vitals](../../tools/play-vitals/README.md) (`PLAY_SA_KEY`,
kept outside the repository). A draft edit was opened, read, and DELETED (204);
nothing was written.

| Call | Result |
| --- | --- |
| `edits.insert` / `edits.delete` | 200 / 204 |
| `edits.listings.list` | 200, two languages: `fr-FR` (default), `en-US` |
| `edits.images.list` per type | 200 (one transient 503 on en-US `sevenInchScreenshots`, retry) |
| `edits.details.get` | 200 (`contactWebsite` is `https://canari-emse.fr`, the OLD name) |

Writes (`listings.update`, `images.upload`/`deleteall`, `edits.commit`) were deliberately NOT probed;
the scope is `androidpublisher`, so they are expected to work and the first real upload is the proof.
Current image counts: fr-FR 5 phone, 3 seven-inch, 0 ten-inch, 1 feature graphic, 1 icon;
en-US 0 phone, 0 ten-inch, 0 feature graphic, 1 icon (seven-inch unreadable at the time).

**App Store Connect** - READABLE since 2026-10-12. The issuer ID is
`b0bcfe88-4988-4f78-a80d-84c17642c7fc` (App Store Connect > Users and Access > Integrations; NOT a
secret - it identifies the team, and the `.p8` is what signs), the key id is in the private notes, and its
`.p8` is kept outside the repository. That is all an ES256 token needs (an
individual-key token, without the issuer, was refused 401). The app id is `6793060521`
(`fr.emse.canari`). On 2026-10-12 only `fr-FR` existed on the version localizations, and the
description named no platform.

## 2. The current Play texts and what is stale (2026-10-09)

| Field | fr-FR | en-US |
| --- | --- | --- |
| title | `Canari - Mines Saint-Etienne` | `Canari` |
| short | `Le reseau des Marteaux` | `The student life and encrypted messaging app developed by Les Rootz.` |
| full | 6 bullets: MLS messaging, associations, events, news and polls, shop (Stripe), calls and media | same six |

Stale against `store/whats-new.txt` (v1.1.2) and `CHANGELOG`:

1. **"Stripe" is false, and so is any payment promise (2026-10-22).** Stripe was removed (#1589)
   and Lydia, the only provider left, was NOT live in production when this was written; it is live
   since 2026-11-06 ([backlog WP-LYDIA-1](frontend/modules/payments.md)). The "name no provider"
   rule still holds (a store text never names a processor), and the payment promise stays out until
   the lead decides it is true for users. A listing may therefore name no provider AND promise no
   payment, shop or ticketing flow that rests on one: `FORBIDDEN` in `tools/store-listings/listings.mjs`
   now refuses "paiement", "payment", "billetterie" and "ticketing". The shop bullet is OUT of
   both texts until that decision; it comes back in the same week as that stable.
2. **"audio calls" is false.** Calling is held off (`CALLS_ENABLED = false`). It becomes true with
   the stable that flips `CALLS_COMPILED`, AUDIO 1:1 only (owner, 2026-10-21): the bullet then says
   audio calls and never video, and changes in the same week as that stable, with the store answers
   of [calls, B14](frontend/modules/calls-store-answers.md#the-store-answers-b14).
3. Missing, and shipped: audiences (an agenda scoped to your campus and programme, staff following
   a whole campus), Canareels (short videos, camera tab), communities, institutions created in-app,
   the carte de la vie asso poster generator, nominative read grants.
4. The two languages disagree: the fr title carries the school, the en one does not; the short
   descriptions differ in meaning. Pick one shape (the disclaimer "not published by the school
   administration" stays).
5. `contactWebsite` still names `canari-emse.fr`; the name is `canari.emse.fr` since 2026-09-25.
6. en-US has no screenshots at all, and the fr-FR ones likely predate the Liquid Glass chrome and the
   section navigation (to be confirmed by looking at them, not by date).

The App Store texts (description, keywords, promo text, subtitle) are unread (section 1).

## 3. Required sizes (verified 2026-10-09 on the stores' own pages)

**Google Play:** JPEG or 24-bit PNG, no alpha; each side 320-3840 px for phones, long side at most
2x the short; up to 8 per device type, at least 2 overall; tablets and Chromebooks: at least 4,
sides 1080-7680 px. Content: the real app, no device frames or people holding a phone, text overlay
under 20 % of the image, no "best"/CTA/store badges, notification bar cleaned, alt text <= 140 chars,
overlays localized. Feature graphic 1024x500, required, no alpha. The Mi 9T's native 1080x2340 is
valid as is.

**App Store:** the mandatory iPhone set is the Dynamic Island medium display, **1179x2556 or
1206x2622**. The iPhone 12 is 1170x2532 ("Face ID medium", accepted but NOT the mandatory class), so
a mandatory-class device or simulator is needed for that set. Accepted larger: 1260x2736, 1290x2796,
1320x2868. iPad 13" (2064x2752 or 2048x2732) is mandatory ONLY if the app runs on iPad (check
`TARGETED_DEVICE_FAMILY`; iPhone-only means no iPad shots). 1-10 per size, jpeg/jpg/png, no alpha
channel. The `ios.mjs shot` PNG must be flattened (alpha dropped) and checked against the accepted
list before upload; never resample silently.

## 4. Privacy: the constraint that shapes the pipeline

**Since 2026-10-16 dev holds no production row**: a fictional seed (ten `Fictif` people, six
fictional associations, their posts and events) plus whatever testers create there
([dev-environment](infrastructure/dev-environment.md#the-data-a-fictional-seed-and-nothing-from-production)).
That is option B below, reached for a privacy reason rather than for the screenshots. Two things
still put a real person on screen: a TESTER's own row (testers sign in with their real MiConnect
account, so a directory or member list on dev shows their names), and Authentik being ONE instance
for dev and prod ([backlog](backlog.md)), so creating a fictional sign-in is production-adjacent and
is the user's gesture, never an agent's. Until 2026-10-16 dev was a full copy of production, and the
two options were:

* **A. Scoped demo content on the copy.** Fictional users on a fictional campus plus fictional
  associations and posts; only screens where audiences already scope the data are shot. Cheap, but
  the association directory, search and member lists are not scoped and must be avoided. The risk is
  human: one wrong screen leaks.
* **B. A demo estate with an EMPTY database** holding only fictional rows. **This is what dev is
  now**; shoot right after a `dev-reset`, before testers sign in, and the checklist below still
  applies to every frame.

Checklist applied to EVERY frame before it leaves the scratchpad (a person looks at each PNG):

1. No real name, photo, e-mail, phone, student number, token, or id in visible text.
2. No real association, institution or event; posts and shop items are invented text.
3. Avatars are generated or initials, never photos of anyone.
4. Status bar clean (section 6), no notification, no other app.
5. The "Environnement de test" banner on dev is hidden or cropped; no URL bar (native app shots only).
6. No Lydia or payment identifier, no QR with a real ticket.
7. Chat frames show only the fictional conversation.
8. EXIF/metadata stripped; file names carry no account name.

## 5. The demo data seed

Each step idempotent and logged:

1. **User (owed):** create N fictional Authentik users the way the existing dev test accounts were, with the
   campus/programme attributes (a mix of saint-etienne and gardanne), credentials kept in the
   private harness state, never in the repository.
2. Sign in once per account on dev so core-service creates the profile rows.
3. Through the real API with those sessions (harness `login.mjs`/`accounts.mjs`): display names and
   generated avatars, 3-4 fictional associations and an institution, members, posts (one with a
   poll), agenda events inside the audience scope, shop items.
4. **Chat is E2E (MLS)**, so no server-side insert is possible: two live clients must exchange the
   messages. Reuse `tools/cross-client-harness` (`chat.mjs`, `invite.mjs`, two `chrome-w*` profiles)
   to create a DM and a group and send scripted French messages; the phones then join through the
   normal flow and receive history by the seed/welcome path.
5. Teardown: the seed writes a manifest of what it created and a teardown deletes exactly that
   (allowlist, never a pattern), so dev returns to the copy.

## 6. Capture

* **Mi 9T** (`adb exec-out screencap -p`, see `tools/phone-bench/phones.py`): enable system UI demo
  mode (`settings put global sysui_demo_allowed 1`, then `am broadcast -a com.android.systemui.demo
  -e command clock -e hhmm 1200`, plus `battery`, `network`, `notifications -e visible false`) and
  Do Not Disturb. The installed app must be the dev-pointed pre-release build. The bench phones are
  a sandbox; the Pixel 6a is the user's and is never used.
* **iPhone 12** (`bun tools/ios-device/ios.mjs shot <file.png>`): 1170x2532. The status bar cannot be
  forced through WDA: charge the phone, Do Not Disturb on, and check the bar by eye. Cropping is not
  allowed (it changes the size). The mandatory 1179x2556 class needs a newer iPhone or the Xcode
  simulator: owed question.
* Shot list (up to 8 per store, same story in fr and en): conversation list, a conversation, news
  feed with a poll, agenda, association page, shop, Canareels viewer, sections hub. Any text overlay
  is added after capture, under 20 % of the area, localized.

## 7. Upload scripts to add under `tools/store-listings/` (not written yet)

* `play.mjs` reusing `tools/play-vitals/lib.mjs` (`api`, `PUBLISHER`): `read` (dump listings and
  image counts), `texts` (listings.update from `store/listings/<lang>.json`), `images` (insert edit,
  per language and type `images.deleteall` then `images.upload` with `uploadType=media`, validating
  size and ratio locally first, then `edits.commit`). Dry run by default, `--apply` to write; the
  edit is deleted on any failure.
* `asc.mjs` reusing the JWT code of `tools/app-store/submit.mjs`: read and write
  appStoreVersionLocalizations, appInfoLocalizations and appScreenshotSets (reserve, upload parts,
  commit). Texts are editable only on an editable version, so they ride a release.
* Sources of truth in `store/listings/` (texts per language as files) and a screenshot manifest
  (file, store, language, alt text); the PNGs stay OUT of the public repo until reviewed.
* A test failing if a listing text names a removed feature (Stripe, calls) or an image breaks the
  size table above.

## 8. The redo of the whole listing (decided by the user 2026-10-22: texts AND screenshots)

**Status: DRAFT. Nothing is uploaded and nothing here changes a store data declaration.**

### 8.1 Texts - redrafted 2026-11-09 against production `v1.6.8`, still not uploaded

Owner decisions (2026-11-09), binding: the audience is all students, in a neutral tone ("tous les
etudiants", never "eleves"); Canari is presented as the student-life app, messaging being one part
of it, with end-to-end encryption named in the short description, the promotional text and the
description; nothing that is not in production. **"Le reseau des Marteaux" is KEPT** (owner, same
day: he likes it) as the fr Apple subtitle and the opening of the Play fr short description; the
English side says "The Marteaux network".

**Shop, cotisations and payment are in the texts as plain features (owner, 2026-11-09: "la boutique est
active, de meme que les cotisations etc.").** The wording says associations run registration forms
with online or cash payment, manage cotisations and have a shop; it names no provider, makes no
security claim and does not promise it for every association. The wiki itself still lists the Lydia
readings as owed (a validated Business observed through a form, the guest payment, each
association's re-onboarding: [WP-LYDIA-1](frontend/modules/payments.md)),
so this line rests on the owner's statement, not on a reading. **Ticketing is not a built feature and
stays out** ("billetterie", "ticketing", "ticket"): "paid registrations" says the idea.

Advertised, all in production: encrypted chats and communities, feed, polls and reposts, CanaReels
and sharing a post or reel into a chat, audio and video calls, lives, bookings, forms, follow
requests and the bell, "Campus" events, the carte de la vie asso, the guided tour. **Not
advertised, on purpose:** ticketing, filming a reel inside a chat (dev builds only), birthdays, widgets, the
follow chip everywhere, suggestions, live replays, the sign-in handoff, and a ticketing flow.
The product writes "CanaReels", and the English says "association", never "club".

Guard: `FORBIDDEN` in `tools/store-listings/listings.mjs` lets calls, the shop, cotisations and online
payment through (they are true); it refuses Stripe, Lydia, superlatives, the old domain, any
payment-security claim (secure payment), billetterie, ticketing and ticket words, and the spelling
"Canareels". Limits as the stores state them: Play
short description 80, Apple subtitle 30, promotional text 170, keywords 100.

The disclaimer "not published by the school administration" stays. The Apple name field is
plain `Canari` and is not in the JSON.

### 8.1b The declarations only the owner can change (found 2026-11-09, read from the public pages)

Data Safety (Play) and App Privacy (Apple) live ONLY in the two consoles, never in this repository,
and no agent changes them. Where they disagree with the code and the privacy policy:

| # | Declaration | Today | To be read against |
| --- | --- | --- | --- |
| 1 | Apple App Privacy | "Data not collected" | The server stores name, login id, user content, device ids and push tokens, presence and message metadata; Play declares name and user id as collected |
| 2 | Play "payment info" collected and shared | Stripe-era answer | Stripe is gone; the app keeps amount, product, status and a provider transaction id, never bank details |
| 3 | Play shared list (audio, photos, videos, files) vs Apple | Declared on Play, absent on Apple | One answer for both stores, including whether end-to-end audio counts as collected (the owed question of [calls](frontend/modules/calls-store-answers.md#the-store-answers-b14)) |
| 4 | Messages, device or other ids, app activity | Declared on neither | Stored per the privacy policy |
| 5 | Purchase history, phone number, e-mail | Declared on neither | Records and guest data of paid forms |
| 6 | Apple age rating | 13+ | The policy says not for people under 15; Play shows parental guidance |
| 7 | Apple privacy-policy URL | the old name | Must be `https://canari.emse.fr/legal/privacy` |
| 8 | Play `USE_FULL_SCREEN_INTENT` declaration | status unknown | In the manifest since the native ring |
| 9 | Play foreground service `specialUse` (`FOREGROUND_SERVICE_SPECIAL_USE`, `MailWatchService`) | **not declared - OWED before the first store build carrying it** | The new-mail watch of mail lot 4: a persistent connection to the school's mail server while the user's switch is on, no other type fits; since lot 4b it also starts at boot and after the process is killed, still only while the switch is on - say so in the justification ([mail-client-transport](mail-client-transport.md#as-built---lot-4b-the-native-android-watcher)) |

### 8.2 Screenshot shot list - to be taken on a BENCH PHONE, real chrome, never browser emulation

Why not emulation: it has no real status bar, no Liquid Glass chrome on iOS, and renders only what
Chromium draws. Devices: the Android bench phone (native 1080x2340, valid for Play as is) and the
iPhone when it is usable (1170x2532 is accepted, the mandatory class is 1179x2556, section 3).
Account: a dev account on FICTIONAL data only (sections 4 and 5); language fr first, en second from
the same data with the app in English. Order, same story on both stores, at most 8:

Where each screen lives in `v1.4.0-alpha.4` (read from `places.ts`, 2026-10-22): the phone's bottom bar has
FOUR icon-only tabs, in order Posts (`/posts`), Communities (`/communities`), Chats (`/chat`) and
Dashboard (`/dashboard`). The agenda (`/calendar`), notifications, forms, bookings and shop are NOT
tabs: they are reached from the dashboard (the sections hub). An association page is
`/associations/<slug>`, and the Canareels camera is the tab LEFT of the feed (swipe right). Shot 4 is
therefore taken from the dashboard, not from a tab, and the entry point of the Canareels viewer and of
the carte de la vie asso is still to be confirmed on the device before shooting. The shop route exists
and the owner says the shop is active (2026-11-09); a shot of it is his call.

1. Conversation list, then one open conversation (encrypted messaging, the lock shown).
2. A community with its channels and a few messages.
3. The news feed with a poll that has votes.
4. The agenda, three events across two associations.
5. An association page.
6. A Canareels viewer.
7. The sections hub (shows how much is in one app).
8. The carte de la vie asso (officers' screen) - only if a fictional officer account exists.

**Hidden or absent in every frame:** the "Environnement de test" banner, the URL bar (native app
only), notifications, a real status bar clock/battery (use the demo-mode settings of section 6),
any real name, photo, e-mail, phone, id, association, QR code or payment identifier. A person looks at
every PNG against the checklist of section 4 before it leaves the scratchpad. No device frame, no
"best/CTA/badge" overlays, any text overlay under 20 % of the area and localized.

### 8.3 Only the user can do or decide

* Which screens to show (the list above is a proposal), and the fictional officer account of item 8.
* The fictional accounts on dev: the identity provider is ONE instance for dev and prod, so
  creating a user there is a production-adjacent gesture ([backlog](backlog.md)).
* Any upload to Play Console or App Store Connect (`play.mjs` is dry-run by default; `--apply` is the
  user's), and App Store texts, which ride a release.
* **Any store data declaration** (Data safety, App Privacy, content rating, ads): never changed by an agent.
* Whether a ticketing line ever returns to the listing: it needs a built ticketing feature first.

### 8.4 Next steps

1. User reviews the two drafts and answers 8.3.
2. A fictional dev dataset exists (section 5), then capture on the bench phone, user views every frame.
3. `tools/store-listings/play.mjs` dry-run; apply only on the user's word.

## 9. The reproducible screenshot pipeline (decided 2026-11-09)

**Owner decisions, binding:** the real app on dev, rendered at exact store sizes, composed by script; six
shots in this order - promise (conversation list), encrypted messaging, communities, feed and polls,
agenda and associations, privacy; bare rounded UI with no phone frame, cropped at the bottom, on the
field `#f6c232`, caption at the top in Fredoka bold, ink `#151b2c`, three to six words and an optional
short sub-line; LIGHT theme; French and English sets with the same layout. This section SUPERSEDES the
bench-phone plan of 8.2 for the store images (a phone frame-less web render has no status bar to clean;
the Mi 9T path stays valid for a native-chrome shot).

Tooling: [tools/store-screenshots](../../tools/store-screenshots/README.md). Sizes: Apple 6.9in
1320x2868 (accepted larger class of section 3), Apple 6.5in 1284x2778, Play phone 1080x1920, feature
graphic 1024x500; output is RGB PNG without metadata. Capture is a 390x1000 CSS viewport at 3x in a Chrome
signed in on dev, so the web layout (not the native Liquid Glass chrome) is what the stores show: a
choice to confirm on the first review.

**Demo scenario:** one integration and party week - invented common first names, generic associations
(no real name), a group conversation, a poll, an event. **Photos:** free-licence Commons images only,
each recorded with source URL, author and licence in `photos.manifest.json`; the files are downloaded,
never committed. **Gate:** `verify` refuses a set while a `Canari Test` or `Fictif` string is on screen
or a scenario string is missing, so the checklist of section 4 is partly asserted instead of read.

**Owner rulings of the same day:** captures are NATIVE, from the iPhone 12 and the Mi 9T (the installed dev
app, real chrome, theme and language set in the app); the browser path is a layout preview and
`compose` refuses a non-native source for a final file; the demo names are set in the app's own data, never
in the identity provider; every person and medium must look real (no initials circle, no empty image) and
`verify` fails a shot showing one. **Apple sizes, read on Apple's page on 2026-11-09:** the ONLY mandatory
iPhone class is Dynamic Island (medium), 1179x2556 or 1206x2622; the 6.9in set (1320x2868) and 6.5in set
(1284x2778) are optional, the larger being the fallback chain. The owner ruled to produce only the mandatory
class: `sizes.json` holds 1206x2622 for Apple, 1080x1920 for Play phones and the 1024x500 feature graphic.

**State (2026-11-09, evening):** the dev demo content is seeded in French (names, associations, posts with a
poll, events, one group conversation, four DMs, two communities, all from live clients after the demo seats
were emptied through the product); the Android native capture and the composition run end to end; the manifest
holds 6 Commons SCENE photos with source, author and licence (no portrait: faces are invented geometric
avatars, served by the dev-only override of #3219); three scene-photo posts went through the real composer; the iOS capture path is written (tab and link taps, the accessibility tree as the page probe) but has not run on a signed-in iPhone; both phones' local debris is cleaned. NOT done, with what lifts each:
[README](../../tools/store-screenshots/README.md#what-is-blocked-2026-11-09-evening-and-what-lifts-each) -
the avatars on dev (the override must be deployed), a signed-in iPhone for the iOS capture, the English pass (it sets the French content aside, so it runs after the French capture). Event covers appear only in the event detail modal, which no shot opens, so none were posted.

## Decided by the owner, 2026-11-09/10

- The two CC BY-SA photos in the store screenshots are replaced by CC0 photos.
- Apple age rating **13+** (the youngest students are 16); the store UGC answers and register entry C19 no longer say "adults" ([store-ugc-answers](store-ugc-answers.md)).
- The deleted dev demo communities stay deleted.
