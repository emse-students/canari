# chat-delivery: link preview cards

## Purpose

How a pasted link becomes a card: the payload `GET /api/mls/link-preview` builds from a page, a MiGallery
album, a YouTube link or an oEmbed declaration, and how the client draws the card, icon and badge. The
guard, the caches, the image proxy and link safety are on
[chat-delivery-security-and-link-preview](chat-delivery-security-and-link-preview.md); this page does not
repeat them.

## Where it lives

| What | Path |
| --- | --- |
| Resolution order, redirect walk | `apps/chat-delivery-service/src/controllers/security.controller.ts` (`resolveLinkPreview`, `fetchThroughCheckedHops`) |
| Payload, icon, oEmbed, MiGallery, YouTube | `src/utils/url-guard.ts` |
| Tests | `url-guard.spec.ts`, `url-guard.oembed.spec.ts`, `security.controller.link-preview.spec.ts` |
| Card | `frontend/src/lib/components/messages/LinkPreviewCard.svelte` (+ `.cascade`, `.migalleryHero` tests) |
| Link text/in-app detection | `frontend/src/lib/utils/publicAppUrl.ts`, `components/shared/AppLink.svelte` |
| Ecosystem sites | `frontend/src/lib/utils/ecosystemHosts.ts` |
| Icons | `frontend/src/lib/utils/faviconCandidates.ts`, `previewImageProxy.ts` |

## How it works today

### Resolution order (`resolveLinkPreview`)

1. YouTube (`fetchYouTubeOEmbed`): no HTML fetch at all.
2. MiGallery album link on the gallery host (`fetchMiGalleryPreview`).
3. Otherwise the page: `text/html` only, `content-length` at most 1 MB, body cut to 220 000 characters,
   fetched through the redirect walk. `buildLinkPreviewPayload` reads `og:title` or `<title>` or the hostname,
   `og:description` or `description`, `og:site_name`, `og:image`, then `extractIconUrl`.
4. If the page declares `<link rel="alternate" type="application/json+oembed">`
   (`extractOEmbedEndpoint`), the endpoint is fetched through the same guard (`fetchOEmbedData`) and merged
   (`mergeOEmbedIntoPayload`). The preview is served whatever the oEmbed outcome.

Every outbound call in this function goes through the `reachOr` wrapper, which turns "no answer" into
`UpstreamUnreachableError`.

Payload fields are truncated: title 180, description 280, site name 120 characters.

### Two URLs

`buildLinkPreviewPayload`, `extractIconUrl`, `extractOEmbedEndpoint` and `mergeOEmbedIntoPayload` take
`targetUrl` (the link as written: the payload's `url`, hostname fallbacks, the cache key) and `baseUrl`
(where the HTML came from, `currentUrl` after the redirect walk: every relative reference, the
`/favicon.ico` convention, the oEmbed href and thumbnail). `baseUrl` defaults to `targetUrl`. The card still
shows and opens the link as written.

### oEmbed merge

Open Graph wins wherever both speak. oEmbed only fills gaps: a title where the page fell back to the
hostname, `thumbnail_url` where there is no `og:image`, `provider_name` where the site name was the host. It
adds `author_name` as the description when the page declared none. `fetchOEmbedData` returns an
`OEmbedUnavailable` typed `refused`, `unreachable`, `status`, `not-json` or `malformed`; `refused` and
`unreachable` log one WARN, the others one debug line.

### MiGallery album cards

`fetchMiGalleryPreview` calls MiGallery `GET /api/albums/:id/preview` with `MIGALLERY_PREVIEW_API_KEY` (a
`preview`-scoped key; the shared `MIGALLERY_API_KEY` is read only while it is unset, with a WARN once per
process, see [legacy-compatibility](../legacy-compatibility.md)). The base URL comes from `MIGALLERY_API_URL`
for the call only; URLs handed to the browser are built from the link's own origin. The route answers name,
date, location and visibility for every visibility, never grant lists. Only a UUID album id is ever placed in
the path sent with the key.

Covers are public and keyless at MiGallery: `/cover` (square, the tile) and `/og-cover` (wide 1200x630, the
hero banner, `galleryWideCoverFor`, named for every album). They go through the ordinary image proxy. The
client checks the wide cover decodes and falls back to the square.

When MiGallery does not give the card the page is read as a fallback, and each branch logs:

| MiGallery answered | Log |
| --- | --- |
| 401 / 403 | ERROR, the key must hold the preview scope |
| 404 with `code: album_not_found` | WARN, no such album |
| 404 without that code | WARN, no preview route yet (a MiGallery older than the route) |
| other status, no name, or transport failure | WARN with the status or cause |
| no key at all | WARN once per process |

The album id is never logged: for an unlisted album it is the link.

### Icons

`extractIconUrl` reads the page's own `<link rel="icon">` (also `shortcut icon`, `apple-touch-icon`): largest
declared `sizes` wins, then an `apple-touch-icon`, then any other; the href's scheme must be http(s). With no
declaration it is `/favicon.ico` of the base origin. Client side `faviconCandidates` orders: declared icon,
`/favicon.ico`, `/favicon.svg`, `/favicon.png`, `/apple-touch-icon.png`; the globe is shown only when all
fail.

### The card

- Illustration cascade: `og:image`, declared icon, conventional favicon paths, globe. The image counts only
  after an off-screen `Image` probe decodes it; the favicon chain is walked with probes too, never by
  cascading the displayed `<img>`'s `onerror`. The chain is walked only when it is what the card would draw
  (not for a cover card, not while pending, not while the Open Graph image holds).
- Badge and title never repeat each other:

| Card | Badge | Title |
| --- | --- | --- |
| external | host (`parsed.host`) | `og:title` |
| external, ecosystem site | the site's name (`ecosystemSiteFor`) | `og:title` |
| in-app, typed entity | the kind (Publication, Association, Formulaire, Profil) | entity name |
| in-app, plain route | `CANARI_BADGE_LABEL` | `publicAppLinkLabel()` |

- `ecosystemHosts.ts` maps the hosts we share users with (`gallery.mitv.fr`, `sky.mitv.fr`,
  `cercle.canari-emse.fr`, `portail-etu.emse.fr`, plus the `sky.emse.fr` and `cercle.emse.fr` aliases) to
  display names, and carries the paths that get the cover-first card (a MiGallery album). It bundles no logos:
  the card resolves each site's own favicon. A new site is one entry.
- `isPublicAppUrl` accepts `PUBLIC_APP_HOSTS` plus the host of `publicAppOrigin()` and nothing else.

## Rules in force

- Open Graph wins over oEmbed, because a site with good tags must never be made worse.
- A relative reference resolves against the page that answered, never the link as written, because a
  shortener's origin hosts none of the files it redirects to.
- Favicons come from the site itself, never an icon service, because a third-party service leaks every
  browsed hostname from an end-to-end encrypted conversation and answers a placeholder for hosts it has not
  crawled.
- An image is public and needs no key, a metadata read does, because an external site embeds a cover from an
  `<img>`, which carries no key; the key therefore never leaves this service and only the preview route uses it.
- A MiGallery card is read from the preview route, never from the page, except as a logged fallback, because
  the page sends an anonymous reader to sign in and yields the generic card.
- Never `og:site_name` as the external badge, because many sites set it to the page title and the card would
  print the same sentence twice.
- The app is an exact host, never a `*.canari-emse.fr` suffix, because sibling subdomains are separate sites.
- A scheme is checked explicitly on every href taken from markup (`new URL('javascript:...', base)` resolves
  rather than throws).
- The in-app label names the destination, never the app, because every surface showing it already says Canari.

## How to verify

- In `apps/chat-delivery-service`: `bun run test -- url-guard security.controller.link-preview` (jest, run on
  node by the package script); in `frontend`: `ecosystemHosts.test.ts`, `faviconCandidates.test.ts`,
  `publicAppUrl.test.ts`, `LinkPreviewCard.cascade.svelte.test.ts`.
- Log tag `[LINK_PREVIEW]`: any MiGallery WARN/ERROR above is a degraded card, not noise.

## See also

- [chat-delivery](chat-delivery.md) (index), [security and fetch guard](chat-delivery-security-and-link-preview.md)
- [design-reference](../frontend/design-reference.md) for the card's tokens
