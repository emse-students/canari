/**
 * TEMPLATE for the ONE machine-local file this rig needs. Setting it up is two steps, because the
 * values and the pointer live on opposite sides of the repository boundary.
 *
 *   1. Create `<repo>/../../canari-harness/` and put the REAL values there, in a `names.mjs`
 *      holding everything below except `STATE_DIR`. Put `test-accounts.json` beside them (see
 *      `test-accounts.example.json`), and let the Chrome profiles, the debug APK, the phone baseline
 *      and `results.ndjson` accumulate there too. **It moved one level further out on 2026-09-03**,
 *      when the campaign restarted from zero: the previous root still holds that earlier rig's
 *      account file and display names, and a root that cannot be reached by the old path cannot be
 *      half-inherited by accident. Two files were deliberately LEFT there - `play-console-sa.json`
 *      and `google-services.json` - because they are store and build credentials rather than rig
 *      state, and other tooling records their paths.
 *   2. Copy this file to `names.mjs` HERE, and replace its body with the two lines at the bottom:
 *      a re-export of that file, and `STATE_DIR` pointing at it.
 *
 * WHY THE SPLIT. `emse-students/canari` is public. A credential inside the work tree is protected
 * by a `.gitignore` rule, which is a policy; kept outside it cannot be committed at all, which is a
 * structure. That held when the campaign ran against production on real accounts, and it still
 * holds now that it runs against the LOCAL estate on dedicated ones - the accounts are ordinary
 * Authentik users on the production identity provider either way, so their passwords are real
 * passwords. The Chrome profiles are outside for a second reason: they ARE the W1 and W2 devices -
 * profile holds the MLS identity, the session and the enrolment - and `git clean -xdf` does not
 * spare a gitignored directory. **Losing one is cheap in TIME and expensive in MEANING**: the
 * service-account login flow carries no 2FA stage, so a re-login is a username and a password, but
 * a fresh profile is a NEW DEVICE with no history, and every row whose verdict depends on an
 * existing device has to be re-run rather than trusted.
 *
 * WHY ANY OF IT IS CENTRAL. A check must IMPORT from `names.mjs` and never spell a name inline.
 * That is not a style rule: a spelt name is how the peer's real identity reached the public archive
 * once already, and around thirty copies of the same string had drifted into two different spellings
 * before this file existed - which does not fail loudly. A check that clicks a name nobody renders
 * opens NOTHING and then reports on whatever conversation happened to be on screen.
 */

import { fileURLToPath } from "node:url";
import { makeNameHelpers } from "./namesderive.mjs";

/**
 * Every account's DISPLAY name, keyed like `test-accounts.json` and `ACCOUNT_OF`. A DISPLAY name,
 * not a login. A third and fourth account are just two more keys here.
 *
 * `OWNER_NAME` (the owner of W1/A1, as W2 sees it), `PEER_NAME` and `peerNameFor` are DERIVED from
 * this by the COMMITTED `namesderive.mjs` - see the bottom of this template - so the logic that
 * picks a name is reviewed and tested rather than living in a gitignored file.
 */
export const DISPLAY_NAME_OF = { owner: "<owner display name>", peer: "<peer display name>" };

/**
 * The site, as an ABSOLUTE url.
 *
 * **THIS ONE LINE IS WHERE THE CAMPAIGN RUNS**, and it is the whole switch between estates - which
 * this repository denied for a while. The claim was that 89 files carried `canari-emse.fr` as a
 * literal with no central constant; measured 2026-09-02, the navigation literals were ZERO, the 120
 * bare occurrences were CDP tab matchers matched by SUBSTRING, and the anchored comparisons were
 * zero. A count of occurrences is not a measurement of coupling. Since 2026-09-03 the campaign
 * targets the LOCAL estate.
 *
 * **IT IS `8081`, THE NGINX ENTRY - NEVER `1420`, THE VITE DEV SERVER.** They are two different
 * stacks that both answer, which is why the wrong one does not fail loudly: 1420 is one process
 * proxying to the services, 8081 is the single public entry point production also has
 * (`infrastructure/local`, `canari-local-nginx-1`). The rig reasons about the deployed shape, and
 * three of its modules already spell 8081 for reasons 1420 cannot satisfy - `a1apk.mjs` maps this
 * port with `adb reverse` so the PHONE can reach the estate at all, `pin.mjs` reads the CSP for it,
 * and `device.mjs` matches the tab by it. This template said 1420 until 2026-09-14, so a machine
 * set up from it ran the campaign against a stack the phone could not join.
 *
 * Navigation used to be written `location.origin + '/chat'`, which reads as harmless and is not: on
 * a freshly opened tab the document is `about:blank`, whose origin is the STRING "null", so the
 * result is not a URL and the navigation throws `Failed to set the 'href' property on 'Location'`.
 * That is a state the harness creates on purpose - every relaunched browser and every spare tab
 * starts there - so anything that recovers a client must not depend on the client already being
 * somewhere.
 */
export const SITE = "http://localhost:8081";

/*
 * **ONLY TWO VALUES ARE ACCEPTED (2026-10-24): the local estate above, or `https://dev.canari-emse.fr`.**
 * Anything else - production under either of its names first - is REFUSED by `site.mjs` the moment
 * any rig module loads, and no rig code path can reach production's containers at all
 * (`estate-target.mjs`). Every module reads `SITE` and `ORIGIN` through `site.mjs`, never from here.
 */

/**
 * THE SSH ALIAS OF THE HOST CARRYING DEV'S COMPOSE PROJECT (`canari-dev`), required when `SITE` is
 * dev and ignored otherwise. `estate.mjs` runs `docker` there to find dev's containers BY LABEL.
 * Machine-local wiring: the alias and the host map behind it are in the private operations notes and
 * never in this public repository.
 */
export const DEV_SSH_HOST = "<ssh alias of the host carrying canari-dev>";

/**
 * DEV'S IDENTITY-PROVIDER VALUES, required by `a1apk.mjs` to build an APK for dev and ignored
 * otherwise - the pre-release pipeline takes the same pair from its `DEV_AUTHENTIK_*` secrets
 * (`android.yml`), and there is no fallback to the local estate's pair. Neither is a secret: the dev
 * web estate serves both in its own bundle, which is where to read them.
 */
export const DEV_AUTHENTIK = { url: "<https://... dev's VITE_AUTHENTIK_URL>", clientId: "<dev's VITE_AUTHENTIK_CLIENT_ID>" };

/**
 * Devtools ports. The Chrome profiles ARE the devices; A1 is an adb forward.
 *
 * W3 IS THE SCRATCH DEVICE, and the only one anything here may wipe. It holds the OWNER account,
 * like W1 and A1, and exists so the HEAL-NEW rows can produce a client that has never seen this
 * account without spending a 2FA per row: `newdevice.mjs` clears the CANARI ORIGIN only, which is
 * where the device identity lives (`mls_device_id_<userId>` in localStorage, the MLS state in
 * IndexedDB), and leaves the CAS and Authentik sessions untouched on their own origins. The PIN is
 * account-level, so the fresh device enters the same one. `newdevice.mjs` refuses any other device
 * by name - see its `WIPEABLE`.
 */
// W6 IS THE SECOND SCRATCH DEVICE OF THE OWNER (1.4.1 campaign, DEV-4 and DEV-6 mint two devices): wipeable
// like W3, owner account like W3, and its CAS session paid once by a human like W3's.
// W7 AND W8 ARE SECOND SEATS OF THE PEER AND THE THIRD ACCOUNT (1.4.1 campaign, BIG-1..3): every
// account but the fourth then has more than one device in the large group.
// W9 IS THE FIFTH ACCOUNT'S ONLY SEAT (ADM-11, ADM-12): the row revokes every device of that account, so no
// other row may rest on it.
// E1 AND E2 ARE THE TWO EMULATOR SEATS (README, "Emulator seats"): their adb serials are fixed in phone-platform.mjs.
export const PORTS = { W1: 9224, W2: 9223, A1: 9333, W3: 9225, W4: 9226, W5: 9227, W6: 9228, W7: 9229, W8: 9230, W9: 9231, A2: 9335, I1: 9444, E1: 9340, E2: 9342 };

/**
 * WHICH PHYSICAL PHONE EACH ANDROID NAME IS - and it is REQUIRED as soon as two are attached.
 *
 * `serial()` used to take the first USB entry adb listed, which was harmless while there was one
 * phone and silently wrong the moment there were two: on 2026-09-04 a Pixel 6a was plugged in beside
 * the Mi 9T and every atom would have woken, forwarded, logged into and measured the wrong device
 * while reporting confidently about A1. Ambiguity is now an error, and this map is how it is
 * resolved - `ANDROID_SERIAL` being the other way, which adb itself honours.
 *
 * A SERIAL IS A DEVICE ID, so the real map lives out of tree with the rest of `names.mjs`. Read the
 * values off `adb devices`.
 *
 * A phone also needs a devtools port of its own in `PORTS` (`A2` above), and the IdP browser takes
 * the NEXT port up - `login.mjs` derives `TAB_PORT` as `port + 1`, so leave a gap between phones.
 */
export const SERIAL_OF = { A1: "<adb serial of the first phone>", A2: "<adb serial of the second>" };

/**
 * WHICH iPHONE EACH `I*` NAME IS - its UDID, as `pymobiledevice3 usbmux list` prints it. A device id,
 * so out of tree like `SERIAL_OF`. `PORTS.I1` is the port `pymobiledevice3 webinspector cdp --port`
 * serves the WebKit inspector bridge on (`phone-ios.mjs`; docs/wiki/cross-client-ios.md).
 */
export const UDID_OF = { I1: "<UDID of the iPhone>" };

/**
 * WHERE EACH DEVICE'S APP LIVES. The phone's is NOT the site's.
 *
 * The mobile app serves its own frontend from `tauri.localhost`, and the Tauri capability allowlist
 * is scoped to that origin. Navigating the phone's WebView to `SITE` therefore does not "reload the
 * app": it leaves the app, and the plugins go with it. The screen then reads
 * `http.fetch not allowed on window "main", webview "main", URL: https://canari-emse.fr/chat` -
 * every request fails, the PIN modal can never settle, and no error is shown either, so the client
 * looks stuck rather than misplaced. That cost an unlock two timeouts before it was read.
 *
 * So route by DEVICE, never by the one constant that happens to be a URL. `SITE` remains what the
 * browsers load and what a link points at; it is not where the phone runs.
 */
export const ORIGIN = { W1: SITE, W2: SITE, W3: SITE, W4: SITE, W5: SITE, W6: SITE, W7: SITE, W8: SITE, W9: SITE, A1: "http://tauri.localhost", A2: "http://tauri.localhost", I1: "tauri://localhost", E1: "http://tauri.localhost", E2: "http://tauri.localhost" };

/**
 * Which account key in `test-accounts.json` each device is logged in as.
 *
 * `pin.mjs` used to take the account by name, so unlocking a client meant remembering which of the
 * two owned it - and the wrong answer does not error, it types the other account's PIN and reports
 * "PIN incorrect" about a PIN that is perfectly correct. The device is the thing a caller actually
 * knows, so it is the thing to pass: `bun pin.mjs --device W1`.
 */
export const ACCOUNT_OF = {
  W1: "<owner key>",
  A1: "<owner key>",
  I1: "<owner key>",
  // The emulator seats: the owner and the peer, the pair every two-client row reads.
  E1: "<owner key>",
  E2: "<peer key>",
  W3: "<owner key>",
  W6: "<owner key>",
  W2: "<peer key>",
  // The 1.4.1 campaign's third and fourth accounts (plan section 4.1): `campaign-fixtures.mjs` seats
  // them here and refuses without a web seat; `launch.mjs` starts these two profiles.
  W4: "<third key>",
  W5: "<fourth key>",
  W7: "<peer key>",
  W8: "<third key>",
  W9: "<fifth key>",
};

/**
 * The phone's wireless adb endpoint, tried when the USB link has dropped.
 *
 * USB is preferred - the LIFE phase cuts the radios, and a wireless transport dies with the wifi it
 * rides on - so this is a fallback and never the default. It is only reachable if `adb tcpip 5555`
 * has been run since the last reboot, and the address changes with the subnet, which is why nothing
 * may depend on it succeeding.
 */
export const A1_WIFI = "<phone ip>:5555";

/*
 * `OWNER_NAME`, `PEER_NAME`, `displayNameFor(key)` and `peerNameFor(device)` come from
 * `makeNameHelpers` (see the bottom of this template). `peerNameFor` is the name a client must click
 * to reach the shared DM; it THROWS for a device whose account is outside the owner/peer pair.
 */

/**
 * The campaign's channel venue. Never MiTV: a private channel is readable by every asso admin.
 *
 * IT IS NAMED AFTER THE CAMPAIGN'S OWN ACCOUNTS, and that is a correctness requirement rather than
 * a convention. A community's slug is derived from its name and is UNIQUE estate-wide, and the rig
 * has run on a COPY OF PRODUCTION since 2026-09-03 - so a plausible French name collides with a
 * real community sooner or later. The first one did, on 2026-09-04: it resolved to a community two
 * real members had owned for a fortnight, which the campaign's accounts could neither join nor
 * rebuild, and `venue.mjs` reported it as a sidebar defect. Keep this implausible as an asso's.
 */
export const VENUE = { community: "Canari Test Venue", channel: "general" };

/**
 * MENTIONS OF ACCOUNTS THAT DO NOT EXIST, LEFT IN THE VENUE CHANNEL BY EARLIER RUNS.
 *
 * MENTION-5 types a well-formed `@[64-hex]` belonging to nobody - that is the row - and the message
 * SURVIVES the check. Every later check that opens that conversation re-renders the chip, asks
 * `/api/users/<id>`, and collects a 404 it has no opinion about: MENTION-2, MENTION-3 and MENTION-6
 * all recorded PASS-DIRTY on echoes of a row they are not related to. The id is a CONSTANT since
 * 2026-09-05 (`ABSENT_MENTION_ID` in `archive/mention.mjs`, derived from a phrase and committed),
 * so the list below can only SHRINK - it holds what the randomised era stranded, and a new entry
 * appearing in it would mean that property broke.
 *
 * OUT OF TREE because 64 hex digits read like an account whether or not they are one, and the
 * repository is public. AN ALLOWLIST, NOT THE `[0-9a-f]{64}` SHAPE: forgiving the shape would
 * forgive a 404 on a real member's profile, which is a defect the campaign exists to catch.
 *
 * Leave it empty on a fresh estate. Read a value off the `dirt_*` payload of a PASS-DIRTY row:
 * `GET .../api/users/<id> -> 404`.
 */
export const STRANDED_ABSENT_MENTION_IDS = [];

/**
 * The derived names and the state directory, so the template alone satisfies every import (the lint
 * gate resolves them on a fresh clone, where no machine-local copy exists). The real copy replaces
 * all of this with the lines in the block below.
 */
export const { OWNER_NAME, PEER_NAME, displayNameFor, peerNameFor } = makeNameHelpers({ DISPLAY_NAME_OF, ACCOUNT_OF });
export const STATE_DIR = fileURLToPath(new URL("./.state/", import.meta.url));

/*
 * ---------------------------------------------------------------------------------------------
 * THE TWO LINES THE COPY IN THIS DIRECTORY ACTUALLY CONTAINS, replacing everything above:
 *
 *   import { fileURLToPath } from 'node:url';
 *   import * as values from '../../../../canari-harness/names.mjs';
 *   import { makeNameHelpers } from './namesderive.mjs';
 *   export * from '../../../../canari-harness/names.mjs';
 *   export const { OWNER_NAME, PEER_NAME, displayNameFor, peerNameFor } = makeNameHelpers(values);
 *   export const STATE_DIR = fileURLToPath(new URL('../../../../canari-harness/', import.meta.url));
 *
 * `STATE_DIR` is read for the profiles (`launch.mjs`), the logins (`accounts.mjs`) and the verdict
 * record (`results.mjs`), and `archive/run.mjs` PRINTS it on the preflight's first line: a second
 * `canari-harness` directory (the one `tools/play-vitals` reads) holds a `names.mjs` of the same
 * shape, and an edit landing there changes nothing - the printed path is what shows which one ran.
 * ---------------------------------------------------------------------------------------------
 */
