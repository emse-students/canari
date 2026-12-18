# Public images carry their true name (2026-12-18)

**Why.** The host in front of Canari counts a GET by its last path segment unless the path ends in an
image or script extension. `/api/media/public/<uuid>` has none, so every logo was a distinct dynamic
address. Public images are static, immutable files: they get their real name, `<uuid>.webp`, as on any
site. Charter: principle 7 (simplicity) - the address says what the thing is. The first fix is fewer
requests ([request bursts](../2026-12-17/request-bursts.md)); this one makes the remaining ones honest.

**Limits (owner, 2026-12-17).** Real images only: never an API or data route, no delay, no random or varied
address to escape a count. Live segments (`/public/live/`, `/public/live-poster/`) are ciphertext and are not
renamed.

## The design

- **Derived where emitted, never rewritten in storage.** `withTrueImageName` (`utils/apiUrl.ts`) turns a
  bare `/api/media/public/<id>[?v=..]` into `<id>.webp[?v=..]`; `publicMediaSrc`, `associationLogoSrc` and
  `apiAssetUrl` go through it, so every logo, group image, card icon and form image is covered, and every
  stored `logoUrl` / `iconUrl` / `imageUrl` stays as it is.
- **`.webp` is the truth for every upload** (`upload/public` re-encodes to WebP). Only images promoted
  from older uploads (`promoteToPublicAssets`) may have kept `png` or `jpeg`: for those media-service
  answers `.webp` with a 301 to the true name, so the suffix is never served as a lie.
- **Server** (`public-asset-name.ts`, `GET public/:id`): the last segment may carry `.webp|.png|.jpg|.jpeg`;
  the id is read without it; same object, same headers for the bare and the named address. No migration.
- **One cache entry per image.** Clients now only ever ask for the named address, so the browser HTTP
  cache and the logo cache (`canari-association-logos-v1`, keyed by URL) hold one entry each; entries
  written under the bare address age out of the 200-entry trim. nginx has no cache for this prefix and
  no extension rule matches it (`location /api/media/public/` is a plain prefix proxy).

## Who parses this path (enumerated)

| Reader | What it does with the path | Change |
| --- | --- | --- |
| migration 106 CHECK on `logoUrl` | allowlist `^/api/media/public/[A-Za-z0-9-]{1,64}(\?v=..)?$` on STORED values | none: stored values stay bare, nothing writes a named one |
| `association-image-url.ts` | same shape, on a value a client sends | none: no client sends the emitted address back |
| `post-preview.service.ts` (media id of `logoUrl`) | reads the stored bare value | none |
| `push-content.ts` | takes a media id, builds the bare URL for the push image | none (bare address still served) |
| Android `CanariFirebaseMessagingService.kt`, iOS NSE | build the bare address | none: still served; a later pass may name it |
| `form-item-images.service.ts` / forms SQL | store and match the bare `imageUrl` | none |
| `serverSeo.ts` | `publicMediaUrl` on the bare path | none |
| nginx `location /api/media/public/` | prefix proxy | none (no regex location catches `.webp`) |
| media-service `GET public/:id` | takes the last segment as the id | now strips a real image extension |

## Left

Server-side emitters (SEO head, push images) still emit the bare address, which works and is rare. Not
measured against production: how many promoted legacy images are not WebP (each costs one redirect).
