# The native apps keep `canari.emse.fr` first and fall back to `canari-emse.fr`

Owner, 2026-12-21: *"Je veux que le canari-emse.fr soit un fallback. Donc canari.emse.fr reste
prioritaire."* The school's IT department may shut down its services under `emse.fr` as early as
2026-12-23; `canari-emse.fr` is our own zone, behind Cloudflare, and still answers for installed apps.

**This is an explicit OWNER EXCEPTION to the rule "a fallback is a signal, never a path"**
([CLAUDE.md](../../../../CLAUDE.md)). It is bounded: it is taken only on a transport failure, proven
before it is used, re-decided at every cold start and resume, and **every use of it is logged at WARN
with its reason** so its rate is measured against the population and never believed unread.

Charter ([principes](../../../principes.md)): **2, the essential is never lost** - an installed app
whose only name disappears loses its endpoint and its users' sessions; **4, independence** - the way
back to the service must not depend on a body that can switch it off.

## The design

- **One ordered pair, baked per native build.** The primary is the existing `VITE_CORE_URL` family
  (`https://canari.emse.fr`); the fallback is the new `VITE_FALLBACK_ORIGIN`
  (`https://canari-emse.fr`). A STABLE bakes both (`android.yml` and `ios.yml` assert the pair, through
  `production_fallback_url` in `.github/scripts/lib/backend-url.sh`). A PRE-RELEASE bakes no fallback:
  `dev.canari-emse.fr` has no `emse.fr` name, so its pair is just itself and the code is inert there.
- **The choice lives in ONE module**, `frontend/src/lib/utils/originChoice.ts`.
- **It switches on a TRANSPORT failure of the primary only** (DNS, connection, TLS, no answer:
  `isTransportFailure`). **An HTTP status is an answer**: a 502 from the primary never switches.
- **The proof is a probe**: the fallback is chosen only if its `GET /api/version` answers 2xx with a JSON
  body (a captive portal's 200 does not count). If neither origin answers, the slot is kept.
- **When it is decided, always primary first**: at every cold start (the first refresh awaits it), at every
  foreground resume (this is also how the app RETURNS to the primary: it probes it first and goes back
  on an answer, logged at INFO), and after a transport failure of a request addressed to the primary
  (the switch in mid-session; the failed request is not replayed, it may be a write). No timer carries
  the choice; the only clock is the probe's own request deadline, which bounds how long "no answer"
  takes to be declared and decides nothing else.
- **Everything follows the choice**: REST and media through `resolveServiceUrl` and, for a base URL
  captured before the choice, through the routed `window.fetch`; the gateway socket through
  `activeOriginUrl`; the first-party origin list of the fetch routing. Access tokens stay in memory.
- **A session survives the switch.** An HttpOnly cookie is bound to ONE host, so a cookie-only Android
  session would be signed out by its first refresh to the other name. Android and Windows
  (`tauri.localhost`) therefore carry the credential themselves, like iOS: `X-Canari-Refresh` in, the
  rotated credential in the body, a store file between launches. The server (`refresh-transport.ts`)
  accepts the header from those origins and returns the body credential; it still sets the cookie and
  still reads it when no header comes, so a build older than this one and the first refresh after the
  upgrade (an empty store, a cookie in the jar) are answered as before. See
  [sessions](../../sessions.md#the-credential-a-client-carries-itself).

## What is NOT covered

- **The web build.** A browser on `canari.emse.fr` cannot change origin: its storage (IndexedDB, keys,
  cookies) is bound to the origin, and a redirect does not carry it. The web has no fallback; a tab on
  the legacy name is redirected, as decided in
  [estate-migration](../../infrastructure/estate-migration.md).
- **A push handled while the app is not running** reads the base URL stored in `push_context.json` at
  sign-in (the primary). Until that file is rewritten after a switch, a quick reply or a background
  acknowledgement made while the primary is down fails and is retried at the next open.
- **The sign-in itself** needs the identity provider to be reachable.

## Server

Nothing in nginx or the backends had to change for the names: production already allows both Host
names and both origins (`ALLOW_ORIGIN` carries both apexes, `render-env.sh`), the three Tauri shell
origins are always allowed, and the legacy name serves `/api/`, `/.well-known/` and assets. The
identity provider already registers `https://canari-emse.fr/auth/callback` and the phone app's
`fr.emse.canari://callback` (`infrastructure/authentik/blueprints/50-providers.yaml`); a phone app
signs in through the custom scheme, so no new redirect URI is needed on either name.
