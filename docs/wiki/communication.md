# Communication material - where every asset lives

Purpose: one index of everything Canari produces to be SEEN by people outside the code (screens,
posters, kits, store pages, logos, tutorials), with its audience and how it is regenerated. It does
not hold the assets' content and it is not a communication plan.

## Where it lives

The folder [communication/](../../communication/README.md) receives the reusable sources and final
visuals that have no other natural home. Material owned by a pipeline stays beside that pipeline; this
page links to all of it.

| Asset | Path | What it is | Audience | Produced or refreshed by |
| --- | --- | --- | --- | --- |
| Campus screen visual | [communication/campus-screens/](../../communication/campus-screens/) (`canari-ecran-1920x1080.png`) | 16:9 visual for projected screens, with the QR code to the web app | students and staff on campus | `landscape.html` rendered by headless Chrome; commands in the folder README |
| A4/A3 poster | same folder (`canari-affiche-A4-portrait.{png,pdf}`) | portrait poster, 2480x3508 px, same message and QR | students and staff on campus | `poster.html`, same commands |
| QR generator and check | same folder (`qr.mjs`, `decode.mjs`) | local QR generation (no online service) and a decoder proving a render still scans | maintainers | `bun --install=fallback`, versions pinned in the imports |
| Alumni kit | [communication/alumni-kit/](../../communication/alumni-kit/) | 18 visuals (square, story, LinkedIn preview) per service, copy-paste texts (French), logos of the five services, store badges, QR to the Portail's `/alumni` page, the single-page source | alumni of the school, through the alumni association and social networks | texts and layout in `source/index.html`, QR via `source/make-qr*.mjs`; figures measured 2026-12-11 |
| Store icons | [store/icons/](../../store/icons/README.md) | Play (512) and App Store (1024) icons, the perch composition, bird and background layers for an icon editor | the two stores, designers | `cd frontend && bun scripts/gen-icon-layers.mjs`, spec in `frontend/scripts/icon-spec.mjs` |
| Store listings | [store/listings/](../../store/listings/) (`fr.json`, `en.json`) | the texts the stores publish, per language | store visitors | written by hand, rules in [store-listings](store-listings.md) |
| Release notes | [store/whats-new.txt](../../store/whats-new.txt) | one text for the App Store, Play and the GitHub release body | users of a stable release | written by hand per stable, contract in [store/README.md](../../store/README.md) |
| Store screenshots | [tools/store-screenshots/](../../tools/store-screenshots/README.md) | exact-size store images of the real app on the dev estate, with invented demo content and free-licence photos (`demo-logos/`, `photos.manifest.json`) | store visitors | `bun shots.mjs`, seeds in the same folder; nothing uploads by itself |
| Ecosystem logos | [frontend/static/ecosystem/](../../frontend/static/ecosystem/) (`sky`, `migallery`, `le-cercle`, `portail-etu`, `.webp`) | logos of the sibling services shown inside the app | app users | edited by hand |
| Brand mark scripts | `frontend/scripts/logo-render.mjs`, `perch-logo.mjs`, `gen-splash-logo.mjs` | render the bird from `static/favicon.svg`, compose the perch mark (store, link preview, embeds) and the launch-screen logo | every surface that shows the logo | `cd frontend && bun scripts/<name>.mjs`; the rules are in [app-icons](frontend/app-icons.md) |
| Link-preview image | [frontend/static/og-canari.png](../../frontend/static/og-canari.png) | image shown when the site is shared | anyone sharing a link | the artwork the perch geometry was measured on |
| Tutorials | [docs/user-guide/tutoriels/](../../docs/user-guide/tutoriels/README.md) | one short PDF per feature plus "Decouvrir Canari", with screenshots (`img-desktop`, `img-mobile`) taken on dev with test accounts | users, associations, prospects | CDP helpers in `tools/tutorial-shots/flow.mjs`, exported by Docs Claude; the standard and plan are in the folder README |
| Demo mode | [docs/user-guide/demo.md](../../docs/user-guide/demo.md) | `bun run demo` runs the interface with invented data, no services: the way to show or screenshot the app without real data | contributors, curious readers | `frontend` scripts `demo` and `demo:dev` |
| Message source | [docs/principes.md](../principes.md) | the charter: what Canari is for and what it refuses; the claims in any publication must match it | everyone writing about Canari | the owner validates changes |

## Rules in force

- The repository is public, so no asset here shows a real person (face, name, message, profile) or
  production data, because a published file cannot be recalled. Captures use test accounts and invented
  data; a visual embedding a real screen is kept out.
- Association contact addresses printed in a text are public and fine; a named individual's address is not.
- Figures in publications (members, photos, stars) are dated, rounded down, and re-measured before
  reuse, because they go stale silently. Those of the alumni kit were measured on 2026-12-11.
- Private material (named contacts, production captures, social-media drafts, the kit's PDF) is kept
  outside the repository, in the private notes.
- Fonts bundled in `communication/` are Fredoka and Nunito, SIL Open Font License 1.1, because it permits
  redistribution with the files.
- `communication/` carries no package manifest, because CI would have to install it: scripts pin their
  dependencies in the import line and run with `bun --install=fallback`.
- User-facing copy in `communication/` stays French and is not routed through Paraglide, because it is
  content, not application UI.

## How to verify

- `bun --install=fallback decode.mjs assets/qr.png` in `communication/campus-screens/` prints the target URL.
- Re-rendering the screen and the poster with the README commands reproduces the committed files byte for byte.
- Store assets: [store-listings](store-listings.md) lists the checks per store.

## See also

[store listings](store-listings.md), [app icons](frontend/app-icons.md), [communication/](../../communication/README.md),
[the newcomer path](../user-guide/index.md), [the charter](../principes.md).
