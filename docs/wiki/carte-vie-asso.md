# Carte de la Vie Asso - Design Doc

Editable poster generator that recreates the hand-made "La carte de la Vie Asso" as a
data-driven, re-editable PDF export. Associations become colored bubbles (logo + color +
president photo + member roster), grouped by theme, laid out on a Canva-style drag & drop
canvas, and rasterised to PDF through the existing snapdom pipeline.

## Goals

- Auto-populate a poster from live association data (name, color, logo, contact, members,
  avatars) so a regenerated map is always up to date.
- Let 1-2 authors (BDE / global admins) hand-arrange bubbles, doodles and free text on a
  canvas, then save the layout as a reusable **project** (re-editable year over year).
- Export a large landscape PDF that matches the on-screen preview exactly (snapdom).

## Access

Gated behind `GlobalAdminOrBdeSuperAdminGuard` (already used for document-reviewers).
The editor lives under `/admin` as a dashboard card.

**A map belongs to ONE space, and its scope is enforced by the server** (owner, 2026-11-08). A BDE's
managers - the per-space BDE standing with `MANAGE_ASSO`, the same predicate as every other BDE
power (`bdeStandingInSpaceSql`, [association-permissions](association-permissions.md)) - list, open,
edit, publish and delete the maps of the spaces their BDE governs, and create a map only for one of
those spaces. A global admin reaches every map. Another BDE's map answers **404**, never 403: a
manager does not learn it exists. A map with no space (one migration 147 could not attach) is
visible to global admins only, and the editor offers them the attach. The scope lives in
`associations/poster-scope.ts` (SQL) and `poster.service.ts` (`get` is the one gate every route
passes).

**A complete redesign of the carte - editor, canvas and model - is wanted later** (owner,
2026-11-08), not in the per-space change: [backlog](backlog.d/the-carte-complete-redesign.md).

## A carte belongs to one space

Decided by the owner on 2026-11-08, built by migration 147:

- **The space is chosen at creation** and never changes afterwards (an unattached map may be attached
  once). The creation picker lists only the spaces the caller manages.
- **The map offers every association of its space**: type `association`, not archived, whose
  audience reaches the space (`ruleReachesSpaceSql`, the same reach the agenda uses). Defined ONCE,
  `offeredAssociationsSql` in `spaces/public-space.ts`: the portail's association directory
  (`GET /api/public/associations?space=`) answers the same set plus the space's ARCHIVED
  associations (an explicit option of the one definition; the carte asks for the living ones only). Reach, not
  "governed by the BDE", because one BDE governs several spaces and a map is about one of them.
- **Each association has a switch, stored in the project** (`poster_entries`, one row per map and
  association: `enabled`, `zoneId`). An association of the space with NO row is NEW - created, or
  given an audience reaching the space, after the map last saw it: it is offered OFF with a
  "Nouvelle" badge in the Associations panel and an alert at the top of the editor, and it never
  reaches the live map until switched on and placed. "Leave them off" writes an OFF row for each,
  which is what makes the badge go.
- **Switching an association off keeps its placement**: the saved layout carries the parked bubble
  (`parkedPlacements`, `lib/carte/mapEntries.ts`) so switching it back on restores it.
- **Zones are the map's own** (`poster_zones`: label, order), created, renamed, reordered and deleted
  in the editor's Zones panel; an association sits in at most one zone of the map (no zone = the
  "Sans zone" group). Deleting a zone moves its associations to no zone.
- **The editor** is one action bar on one line (name, space, Save, the live pill, update / publish,
  remove from the portail, PDF export), the Associations and Zones panels above the settings column,
  and the secondary alerts (memberless associations, overlaps) folded behind one toggle. The canvas
  and the PDF rendering are unchanged.

**Migration 147, what it did to the existing maps.** Each map got a copy of the five global
categories as its zones, and each association it placed an entry (zone = its per-bubble override,
else its category). The live map was attached to the space of formation `ICM` governed by the
association `bde` - resolved in SQL by that stable slug, not a name - and stayed live; associations
it showed whose audience does not reach that space were switched OFF, not deleted. Measured on
production before it ran (read-only): one map, live, 33 placed associations, 31 reaching
`ICM:saint-etienne`, so 31 ON and 2 OFF. The live DOCUMENT is filtered in the same transaction:
only the units and directory lines of an association switched ON on the map are kept (an OFF switch
and no switch are both removed), a directory zone left empty is dropped, nothing else changes, and
the stored fingerprint is cleared since it no longer describes the document - the 2 are off the
portail at the deploy, not at the next republish. Any other map is attached when its creator manages exactly
one space, else left with no space and offline; an ambiguous live map is taken offline with a
`NOTICE`, never guessed. The migration is held for the owner's approval line.

## Editing is desktop-only, and viewing is not

Asked for on 2026-08-27: _"j'aimerais rendre l'edition impossible sur mobile, trop complexe, il faut
ne la rendre possible que sur le PC."_ Arranging bubbles means dragging and resizing objects a finger
covers while it moves them, on a poster wider than any phone.

**The predicate is the POINTER, never the viewport** (`isCoarsePointerDevice`, `(pointer: coarse)`):
a narrow desktop window still has a mouse, and a large tablet still does not. A laptop with a
touchscreen reports `fine` as its primary pointer and keeps the editor. It is watched rather than
sampled once, so device emulation and a tablet gaining a mouse are both handled.

Where the pointer is coarse the poster is still rendered, exportable to PDF and publishable - none of
those is editing. What disappears: the canvas's `editable` flag, the settings and per-bubble property
column (every control in it writes the layout, so it is ABSENT rather than disabled), the rename
control, the Save button - there is nothing to save - and, on the project list, the create form,
which otherwise leads straight into an editor that cannot be used.

## The editor fills the window (owner, 2026-11-11)

The owner's verdict on the old editor: _"des boutons partout, de gros toggles, et en meme temps ca
ne prend qu'une petite partie de l'ecran"_. It was reworked in depth (`routes/admin/carte/[id]`):

- **Full window.** The page is portalled to the body at `--z-page-overlay` (the old "full page"
  mode, now the only mode; a portal because `.page-scroll-wrap` is a containing block, so a
  `fixed inset-0` left in place would cover the scrolled wrapper). The scroll area measures itself
  and the poster is scaled to FIT it (`fitScale`, capped at 2x); zoom is a multiplier on top and its
  control floats over the canvas corner.
- **One top bar:** back, title (rename), space chip, the Carte / Annuaire switch, the save state (a
  status, not a button label), the "En ligne depuis" chip, the publication button, Enregistrer, a
  "..." menu, and the fold button of the side panel. Retirer du portail and Exporter en PDF live in
  the menu.
- **Carte / Annuaire.** The directory is drawn INSIDE the poster (it is part of what is exported and
  published), so the tab does not mount a second canvas: it re-fits and scrolls the SAME poster to
  the directory column (`directoryRect()`), which keeps `posterEl`, the export and the stored
  format untouched. With the directory switched off, that tab says so and offers to show it.
- **Associations and zones are one list.** A zone is a header the rows hang under; a row is a small
  checkbox (on the map or not), the name and a short zone picker. Dragging a row onto a zone files
  it there, dragging a zone's grip onto another zone reorders them. The decisions are pure
  functions in `carte/editorDnd.ts` (`planDrop` - the one decision a drop makes, built on
  `planAssociationDrop` and `planZoneReorder` - `moveZoneId`, `groupAssociationsByZone`) and a
  no-op drop writes nothing. **Keyboard path:** the zone picker on every row, and Up/Down on a zone's
  grip (`carte/ZoneGrip.svelte`): one step per press, any number of presses in a row (the grip is
  never disabled during the write, a press while one is running is ignored, focus is handed back
  after the move), the new position announced in a polite live region. `draggable` sits on a
  wrapper, not the button (Firefox). Zone writes are QUEUED, so a rename's blur during another write
  is run after it rather than lost.
- **Leaving never loses an edit.** An in-app navigation with unsaved or saving work is cancelled,
  the save is flushed and awaited, and the navigation resumes only if it succeeded (a failed save
  keeps the author on the page with its error). Closing the tab shows the browser's prompt, only
  while something is unsaved. While the editor is mounted the app shell is `inert`
  (`actions/inertAppShell.ts`), so Tab and screen readers do not reach the page behind it.
- **Updating the publication needs no server change.** `publish` is already a replacement (one
  transaction clears the space's live map and sets this one), so "Mettre a jour la publication" is
  the same call as Publier: save first, publish the saved state, record its fingerprint
  (`carte/publishAfterSave.ts`: the document is read BEFORE the save and published only if the
  save wrote that state, so an edit made while the save is in flight is never published unsaved; a
  failed save publishes nothing; a double click publishes once). The bar offers nothing about a LIVE
  map until its saved fingerprint is computed, so the button does not flash on open. The bar
  shows it when the live map is OLDER than the saved one **or cannot be compared** (a map published
  before the fingerprint has none: unknown is never "current", see above); when it is current, the
  "..." menu still offers it. The rule is `carte/publishAction.ts`.

## Images on mobile: `apiAssetUrl`, always

Both `<img>` sources on the poster - the president/bureau avatars (`/api/users/:id/avatar`) and the
association logo (`logoUrl`, stored as `/api/media/public/:id`) - are app-RELATIVE paths. In a Tauri
build the page is served from `tauri://localhost` (iOS) or `http://tauri.localhost` (Android), so
they resolve against the shell and are answered with `index.html` by the asset server. The image
fails to decode, `onerror` fires, the initials placeholder behind it shows through, and **nothing is
logged anywhere**: the poster simply had no photos and no logos on mobile.

Every such path goes through `apiAssetUrl()` from `$lib/utils/apiUrl`, which prefixes `coreUrl()` and
leaves anything already carrying a scheme (including `data:` and `blob:`) untouched. Guarded by
`apiUrl.absolute.test.ts`, which scans for `src=` as well as `fetch(` - the scanner had existed for
the `fetch` spelling since 2026-08-11 and this defect walked past it.

## Data model

### 1. Zones (per map) - the global category is gone

Until migration 147 a global `association_categories` table (five rows) and one
`associations.categoryId` per association decided the poster zone and nothing else. They are
replaced by the map's own zones (`poster_zones`) and each association's zone in that map
(`poster_entries.zoneId`), because two spaces' maps do not share a taxonomy and a zone is a choice of
the map's author, not a property of the association.

What each former reader became:

| Reader                                                            | Now                                                                                        |
| ----------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| The category manager on `/admin/carte`                            | Removed; the Zones panel of each editor                                                    |
| The category picker in an association's settings                  | Removed; the zone is chosen in the map's Associations panel                                |
| `Association.categoryId` (entity, projection, update rights, DTO) | Removed from the code; an old build's `categoryId` in a PATCH is stripped by the whitelist |
| `GET /api/associations/categories`                                | REMOVED 2026-12-23 (it was a shim answering `[]`)                                          |
| The poster model (`buildPosterModel`) and the directory groups    | The map's zones and entries                                                                |
| The per-bubble `categoryOverride` in the layout                   | Folded into the entry's zone by 147; still parsed, never written                           |
| The dev seed (`tools/dev-seed`)                                   | Writes neither the table nor the column any more                                           |
| The public API, search, the exports, the portail                  | Never read it - nothing to change                                                          |

The table and the column stay in the schema until a later migration drops them, once a stable that no
longer reads them is the oldest one served ([backlog](backlog.d/held-migrations-and-dead-schema.md#p3---drop-association_categories-and-associationscategoryid-left-in-the-schema-by-migration-147)).

### 2. Poster project (persisted layout)

One row = one saved map. Content (photos/members) is re-resolved at render time so the
stored project holds layout only, never stale rosters.

```jsonc
{
  "id": "...",
  "name": "Carte 2026",
  "theme": "rentree | dark | minimal",   // preset, mirrors calendarThemes.ts
  "background": { "dataUrl": "...", "scrimOpacity": 0, "pageBg": "#..." },
  "bubbles": [
    {
      "assoId": "...",
      "x": 120, "y": 80, "radius": 90,
      "colorOverride": null,              // else hex
      "categoryOverride": null,           // else category slug
      "president": { "userId": "...", "show": true },
      "polaroids": [{ "userId": "...", "role": "Vice-President" }],
      "rosterRoles": ["Responsable Biere", ...],  // free text lines around the bubble
      "z": 3
    }
  ],
  "doodles": [{ "kind": "kebab|wine|robot|...", "x": 0, "y": 0, "scale": 1, "z": 1 }],
  "texts": [{ "content": "...", "x": 0, "y": 0, "font": "...", "z": 5 }]
}
```

Stored as JSON (table `poster_project`, CRUD API). Consider reusing the document-vault
pattern for storage shape if convenient.

## Rendering & export

The edited canvas **is** the DOM that gets rasterised - no separate export renderer, so
preview and PDF never diverge (the whole point of snapdom, see `pdfRaster.ts` header).

- Canvas = absolutely-positioned `<div>`/SVG layers (no heavy canvas lib), so
  `rasterizeElementToCanvas` captures it directly.
- Bubbles: positioned `<div>`, brand color background, logo + president polaroid, roster
  text lines anchored around the perimeter.
- Right panel: text directory grouped by category, generated from members.
- Export: reuse the trombinoscope/calendar path (snapdom -> canvas -> jsPDF), landscape,
  ~1.4:1, multi-page split if needed.
- Fonts: force-load the Variable families like the other exports.

Avatars come from `/api/users/:id/avatar` (same-origin -> snapdom inlines them). Logos via
`asso.logoUrl`. Fallbacks: `generateAvatarColor` + `getInitials` (same as trombinoscope). A member
with no photo gets a 404 there, and its `<img>` is then **removed** from the DOM - see "A hidden
`<img>` is still an `<img>` to the rasteriser" below, which is what the word "img" printed on a
poster was.

## The poster is printed on A0, and every readability floor is an A0 number

Decided by the user on 2026-09-27: A0 and only A0 - no format picker. The frame is an A-series
ratio (`STAGE_WIDTH / SQRT2`), so the same 1600 x 1131 poster fills any A size; what the format
decides is how big a poster pixel is on paper. `carte/export.ts` asks `exportSearchablePdf` for
`format: 'a0'`, which gives **2.106 pt per poster px** (3370 pt / 1600 px). So a text meant to be
read at ~9-10 pt on the printed sheet must be ~4.5 poster px AFTER every scale applied to it.

The phasing below still says "A2" in places, and so do the comments in `layout.ts` and
`PosterCanvas.svelte`: that was the target before the searchable-raster move and is not what the
export does. What the A0 audit still owes (one timed export, then the owner's look) is a row of
[the readings owed](plan.md#readings-owed).

### The 2026-09-27 audit - how it was measured, and the eighteen decisions it produced

Built as #1143-#1149 and shipped in `v0.18.28`. **How it was measured, so it can be re-run**: the
PDF was exported from the prod editor (31 associations) in a SEPARATE Chrome (own profile,
`--remote-debugging-port`, driven over raw CDP from bun); text sizes came from `pymupdf`
`get_text("dict")`, overlaps and per-unit sizes from `GET /api/public/carte`, which carries the same
resolved geometry the poster draws. **Export with the tab in the FOREGROUND** - see "A capture cannot
wait for an animation frame" below.

| #   | Decision (user, 2026-09-27)                                                                                                                      |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| D1  | The poster is printed on A0, and only A0; no format picker.                                                                                      |
| D2  | Autosave stays; a badge says when the live map differs from the saved one, and only an explicit "Mettre à jour la version en ligne" republishes. |
| D3  | Unpublishing is its own confirmed action ("Retirer du portail"); being live is a status.                                                         |
| D4  | Member text leaves the unit's scale - superseded by D12/D13.                                                                                     |
| D5  | The directory lists every member, without "(Membre)".                                                                                            |
| D6  | The blob email stays, raised to the A0 floor.                                                                                                    |
| D7  | Overlaps are WARNED, never moved.                                                                                                                |
| D8  | The raster goes to ~150 dpi on A0 whatever the cost; the cost is measured, not re-decided.                                                       |
| D9  | The PDF line-break fix shipped first, in its own PR, re-verified on all three exports.                                                           |
| D10 | An association with no member stays on the poster, and the editor says so.                                                                       |
| D11 | One PR per group, a dev pre-release measured by the agent, then the user's look.                                                                 |
| D12 | Card text grows only as far as the crown clears; the smallest units reach ~7-8 pt, accepted.                                                     |
| D13 | ONE name size per UNIT, not per poster and not per card.                                                                                         |
| D14 | The published fingerprint covers the layout AND the content; the badge lighting up on a roster change is accepted.                               |
| D15 | "Membre" is dropped in the directory and KEPT on a bureau card.                                                                                  |
| D16 | The generic roles are exactly four: Membre, Member, Adherent, Adherente (case and accents ignored).                                              |
| D17 | An overlap is never raised at publish time.                                                                                                      |
| D18 | The dev pre-release was canari-64's to cut; the chantier cut none of its own.                                                                    |

**D8's cost, measured 2026-11-14** (dev `1.6.12-alpha.2`, desktop Chrome at 1440 px, the tab in the
foreground, the one carte dev holds): "Export to PDF" to a finished download in **2.9 s**, the tab's
JS heap 19 MB before and 23 MB at its peak, a **600 KB** one-page PDF on an A0 landscape page
(3370 x 2384 pt) carrying a 7200 x 5089 raster with its text layer on top; the text runs are set
from 8.6 pt to 109.5 pt. The owner's look at an export is a row of
[backlog](backlog.md#owed-to-the-user---decisions-rotations-and-one-off-clicks).

## The directory is ordered by FAMILY NAME, and that needs two columns

Reported 2026-09-01: the right-hand directory printed each roster ordered by GIVEN name - "Alice
Martin" filed under A. There was no sort bug. The only name a roster row carried was `displayName`,
one joined-up string, and every alphabetical sort over it is a sort on whatever token happens to come
first.

**Splitting that string was rejected.** Which token is the family name is a GUESS, and it is wrong on
a compound surname (`Van Dupont` files under D), on a nickname, and on a mononym - the exact cases a
directory has to get right, because a reader scanning for someone finds them under one letter only.
So `listMembers` now selects `u."firstName"` and `u."lastName"` alongside the display name, the same
two columns `listMembersPublic` has always exposed to portail-etu, and `PosterMemberRef` carries
them.

`orderByFamilyName` in `generator.ts` is the ONE comparator: family name, then given name, then a
member the mirror has no family name for sorting under the name that is PRINTED for them - the only
string a reader can look them up by. Both render paths call it (`PosterCanvas.svelte`'s directory
footer and `publish.ts`'s `directoryLine`), which is what keeps the preview and the published
document identical; they held a copy of the sort each before this. Since 2026-10-05 its rule is
`sortByFamilyName` (`utils/users/familyNameOrder.ts`), the one every on-screen member list uses
too ([chat](frontend/modules/chat-channels-and-membership.md)):
French base collation, and the user id as the final tie-break.

Roster order is untouched: `bubble.president` is still the first row and `bubble.bureau` still the
admins after it, in the order an author arranged with `sortOrder`. Only the directory listing is
alphabetical, and it always was.

**A published carte does not re-sort itself.** `buildPublishedCarte` bakes each directory line into a
string, so a map published before this fix keeps the old order until it is published again from the
editor.

## Phasing

- **P0 - Foundations** (DONE): `category` migration + admin control; `poster_project` table +
  CRUD API behind the guard; `/admin/carte` hub (category manager + poster-project list) +
  dashboard card + nav item; `categoryId` picker in the association profile settings; typed API
  client (`listAssociationCategories`, poster CRUD, ...) + FR/EN i18n. Editor page
  `/admin/carte/[id]` is a stub until P1.
- **P1 - Generator + static render** (DONE, gates green; browser-verify pending):
  auto-populates one bubble per asso pre-grouped by category; renders bubbles + president
  polaroids + a themed text directory; theme picker + background image/scrim; PDF export via
  snapdom. Files: `frontend/src/lib/carte/theme.ts` (3 `CarteTheme` presets colorful/dark/minimal
  - `resolveCarteTheme`), `frontend/src/lib/carte/generator.ts` (`PosterLayout` persisted shape +
    `buildPosterModel` grouping + president detection by role containing "presid"),
    `frontend/src/lib/carte/export.ts` (`exportPosterPdf` = rasterize + jsPDF landscape/paginate),
    `frontend/src/lib/components/carte/PosterCanvas.svelte` (the fixed-1600px DOM that is BOTH the
    preview and the snapdom capture target; initials-behind fallback for broken logo/avatar imgs,
    whose `<img>` is REMOVED rather than hidden on `error`),
    and the rewritten `/admin/carte/[id]/+page.svelte` (loads project + categories + associations +
    rosters, scaled preview via `transform: scale`, Save persists `{version,theme,background}` into
    `project.layout`, Export PDF). Removed the `carte_editor_coming_soon` i18n key; added the
    `carte_poster_subtitle`/`carte_directory_heading`/`carte_theme_*`/`carte_background_*`/
    `carte_scrim_label`/`carte_save_*`/`carte_export_*`/`carte_zone_uncategorized`/`carte_empty`/
    `carte_settings_heading`/`carte_generated_note` keys (FR+EN). No editing/drag yet (that is P2).
- **P2 - Editor** (DONE, gates green; browser-verify pending): the poster is now a freeform
  absolute canvas. `frontend/src/lib/carte/layout.ts` adds `PositionedBubble` (x/y/scale/z +
  colorOverride/showPresident), `seedBubbleLayout` (auto-grid from the P1 zones), `mergeBubbleLayout`
  (reconciles saved positions with the live model - keeps hand-placed spots, adds new assos, drops
  removed ones), `indexBubbleContent`, and `stageHeight`. `PosterLayout` gained `bubbles?` +
  `directoryVisible?`. `PosterCanvas.svelte` was rewritten into a draggable stage: cards drag (pointer
  events, poster-space delta = client delta / viewScale), resize via 4 corner handles (uniform,
  center-fixed scale), z-index, a selection outline, and click-empty-to-deselect; the directory is a
  toggleable fixed footer. The editor page holds `positioned[]` + `selectedId`, renders a per-bubble
  property panel (color override + reset, president toggle, bring-to-front / send-to-back, reset
  position), persists `layout.bubbles` + `directoryVisible`, and nulls the selection before export so
  the handles are not rasterised. New i18n: `carte_directory_toggle` / `carte_editor_hint` /
  `carte_panel_*` (FR+EN). No migration (layout is an opaque JSON blob).
- **P3a - Free text + decoration layer** (DONE, gates green; browser-verify pending): a generic
  decoration layer sharing the bubble drag/resize machinery. `frontend/src/lib/carte/layout.ts` adds
  `Decoration` (union, currently just `TextDecoration`: id/x/y/scale/z + content/color/bold/align),
  `TEXT_BASE_WIDTH`/`TEXT_BASE_SIZE`, `createTextDecoration`, `sanitizeDecorations` (defensive parse,
  no merge - decorations are not tied to live data), and `stageHeight` now also fits decorations.
  `PosterLayout` gained `decorations?`. `PosterCanvas.svelte` drag was generalized: the `Drag` union
  carries a `target: 'bubble' | 'decoration'` + `baseWidth`, with shared `beginMove`/`beginResize`/
  `emitChange`/`select` helpers routing to the right layer (elements carry a `data-el-root` attr so
  the resize handle + empty-stage deselect find their root). A text decoration renders as an absolute,
  draggable/resizable box (placeholder shown only when `editable` + empty). The editor page holds
  `decorations[]` + `selectedDecorationId`, an "Elements" palette (Add text), and a decoration panel
  (content textarea, color, bold, align left/center/right, front/back, delete); export nulls both
  selections. New i18n `carte_elements_heading`/`carte_add_text`/`carte_text_placeholder`/
  `carte_deco_*`/`carte_align_*` (FR+EN). No migration (layout stays an opaque JSON blob).
- **P3b - Doodle palette** (0dae97ac, gates green; browser-verify pending): a second decoration kind
  (`DoodleDecoration`: kind/shape/color) riding the P3a drag/resize machinery. New module
  `frontend/src/lib/carte/doodles.ts` holds the curated `DOODLE_SHAPES` catalog (12 lucide shapes),
  `doodleIcon(key)` (Star fallback), and `isDoodleShape`; doodles render as inline lucide SVGs so
  they stay self-contained (snapdom-safe) and honour the "lucide only" rule. `layout.ts` adds
  `DOODLE_BASE_SIZE`, `createDoodleDecoration`, and branches `sanitizeDecorations` + `stageHeight` per
  kind. `PosterCanvas.svelte` gained a `{:else if deco.kind === 'doodle'}` branch (scalable/recolorable
  box + 4 corner handles). The editor page adds `addDoodle`, a doodle button grid in the palette, and a
  `selectedTextDeco` narrowed derived so text-only controls (content/bold/align) are gated while
  color/front/back/delete stay common. New i18n `carte_doodles_label` + `carte_doodle_*` (FR+EN). No
  migration (layout stays an opaque JSON blob).
- **P3c - Snap guides** (dfadadec, gates green; browser-verify pending): alignment guides during element
  moves, fully inside `PosterCanvas.svelte` (no data model / migration / persisted state). On
  `beginMove`, `collectGuides` snapshots the live DOM rects of every other `[data-el-root]` (so
  variable-height bubbles contribute accurate edges), converts them to poster px, and offers their
  left/center/right + top/center/bottom plus the stage center-x and content margins as guide lines;
  the dragged element's own footprint (`w0`/`h0`) is captured for center/right/bottom anchors. In
  `onWindowMove`, `nearestSnap` pulls the closest edge/center within `SNAP_THRESHOLD` (8 px) onto a
  guide and records the line; dashed guide lines render in the stage while dragging (gated on
  `editable`, so export never rasterises them). Roots carry `data-el-id` for self-exclusion. Holding
  **Alt** bypasses snapping (free placement); the editor hint (`carte_editor_hint`) documents it.
- **P3d - Background blobs** (668412f8, gates green; browser-verify pending): a third decoration kind
  (`BlobDecoration`: kind/shape/color/opacity) riding the P3a drag/resize machinery. New module
  `frontend/src/lib/carte/blobs.ts` holds the `BLOB_SHAPES` catalog (6 organic silhouettes as CSS
  `border-radius` shorthands - fully self-contained so snapdom rasterises them, no SVG/asset),
  `blobRadius(key)` (first-shape fallback), and `isBlobShape`. `layout.ts` adds `BLOB_BASE_SIZE`
  (280), `createBlobDecoration` (defaults opacity 50), and branches `sanitizeDecorations` +
  `stageHeight` per kind. `PosterCanvas.svelte` gained a `{:else if deco.kind === 'blob'}` branch
  rendering a scalable box whose inner div carries the organic border-radius + brand color +
  `opacity/100`, on the same 4-corner handles. The editor page adds `addBlob` (drops the blob
  behind everything via `min(z) - 1` so it washes under the bubbles), a "Blobs" palette (preview
  swatches show each silhouette), and a blob-only opacity slider gated on a `selectedBlobDeco`
  narrowed derived (color/front/back/delete stay common with the other decorations). New i18n
  `carte_blobs_label` + `carte_blob_*` (FR+EN). No migration (layout stays an opaque JSON blob).
  This closes P3; the carte editor now covers text, doodles, snap guides and background blobs.
- **Refonte (user feedback 2026-07-17), 3 steps:**
  - **Step 1 - Cleanup + UX (committed 0a468ded):** dropped the 3 theme presets - `theme.ts` now exports a
    single fixed `CARTE_STYLE` (the warm "vitamine" look); an uploaded background image simply replaces it.
    Removed the "N associations" subtitle. Removed the doodle + background-blob decoration kinds (deleted
    `doodles.ts` + `blobs.ts`; `Decoration` is now just `TextDecoration` - free text is kept). Fixed the drag
    bug where a component only dropped on the next click: native image drag is suppressed (`draggable=false`
    - `-webkit-user-drag:none` on every img) and `beginMove`/`beginResize` call `preventDefault()` +
      `setPointerCapture()`. No migration (layout stays an opaque JSON blob; `layout.theme` is now ignored).
      **CORRECTION PENDING (user 2026-07-17):** the editor "fullscreen" toggle currently uses the Fullscreen
      API (hides the whole browser). **DONE:** replaced with an in-app **"pleine page"** overlay - an
      `isFullPage` `$state` boolean toggling `fixed inset-0 z-50 overflow-auto bg-cn-bg p-5` on the editor grid
      (browser chrome stays); dropped `requestFullscreen`/`exitFullscreen`, the `fullscreenchange` `$effect` and
      the `editorEl` bind; renamed i18n `carte_fullscreen_*` -> `carte_fullpage_*` (FR "Pleine page"/"Quitter la
      pleine page", EN "Full page"/"Exit full page"). Everything else in Step 1 verified good by the user.
  - **Step 2 - Export (agenda DONE; carte deferred to Step 3):** GOAL: keep a STANDARD page format (so it
    prints on real A4/A2 with no added borders) AND make the CONTENT the exact right ratio so it fills the
    page with NO distortion and NO white bar.
    - **Agenda (`utils/calendarExport.ts`) - DONE:** the calendar container is pinned to the EXACT A4-landscape
      ratio - `CALENDAR_CONTAINER_HEIGHT = Math.round((210 * 1080) / 297)` (= 764), the export container AND
      the `buildPreviewInnerHtml` wrapper carry an explicit `height` of that value, and the `MAX_CELL_H` clamp
      is gone so `CELL_H = floor((H - HEADER_H - WEEKDAY_ROW_H - GRID_PAD_BOTTOM)/nRows)` always divides the
      full height (4-row months get taller cells instead of a bottom white bar). Export is a STANDARD A4
      landscape page filled whole: `format:'a4'`, `addImage(...,0,0,pageW,pageH)`. Container == A4 ratio => no
      distortion, no white bar, bg to every edge; prints clean on A4.
    - **Carte export - DONE (Step 3), SUPERSEDED - the export is A0 today, see "The poster is
      printed on A0" above:** now a STANDARD A2 landscape page filled whole. The stage is a fixed
      A2 frame (content is exactly A2 ratio), so `carte/export.ts` dropped the pagination loop for a single
      `pdf.addImage(...,0,0,pageW,pageH)` on `format:'a2'` landscape - no distortion, no white bar, prints
      borderless on real A2.
  - **Step 3 - A2 frame + visual redesign (DONE):** poster stage is now a FIXED A2 landscape frame
    (`layout.ts`: `STAGE_HEIGHT = round(STAGE_WIDTH / Math.SQRT2)` = 1131, `DIRECTORY_WIDTH = 500`; the
    outer `PosterCanvas` div is `width x height` with `overflow:hidden`, bg covers the whole frame). The
    directory moved from a bottom footer to a fixed right-hand column (`<aside>` absolute, top/right/bottom
    inset, `overflow:hidden`, `columns:2`) listing EVERY member grouped by asso (`PosterBubble.members`, all
    members alpha-sorted). Bubbles are confined to the left region: the seed grid + the live drag clamp both
    stop at `bubbleLimitX = STAGE_WIDTH - DIRECTORY_WIDTH` (free text still roams the whole frame), and the
    move clamp gained a `maxY = STAGE_HEIGHT - h0` so units stay in-frame. Each asso is a large
    shape-configurable **blob**: new `carte/shapes.ts` (`CARTE_SHAPES` border-radius catalog of 8 silhouettes
    - `shapeRadius`/`isShapeKey`/`DEFAULT_SHAPE`), `PositionedBubble` gained `shape` (merged defensively),
      and the bubble property panel has an 8-swatch shape picker. The blob holds the logo + name + president
      inside (`showPresident`), and the **bureau** (`PosterBubble.bureau` = asso board members other than the
      president, from `isAdmin`; since 2026-12-22 that is "holds MANAGE_MEMBERS" (`isBoardMember`), no longer "holds any right") fans out as auto-radial polaroids around it (`RING_RADIUS`, evenly spaced,
      capped at `MAX_BUREAU`). Seed units start at `SEED_SCALE = 0.6` so a full roster fits as a starting grid;
      the frame is fixed-height so the editor preview wrapper height is deterministic (`STAGE_HEIGHT * scale`,
      `stageHeight()`/`canvasHeight` dropped). New i18n `carte_shape_label` + parametrized `carte_shape_option`
      ({n}). No migration (layout stays an opaque JSON blob; legacy projects reseed shape/scale on open).
      **BROWSER-VERIFY (snapdom can't run on host):** open a project -> blobs on the left with radial bureau +
      president inside, directory column lists all members on the right; pick a shape per asso; drag stops
      before the directory; export -> single STANDARD A2 landscape PDF, content fills the page, no white bar,
      no distortion, bg to every edge.

## Publishing to the Portail (WP-CARTO-1)

The poster can also go **online** on the portail-etu showcase, where it renders as an interactive
map above the association tiles (each blob links to that association's page). Both halves are
shipped: the publisher here, the renderer in `../refonte-portail-etu`.

### The published artefact is a RESOLVED POSTER (v2)

`poster_projects.publication` (migration 035) holds a document that is deliberately NOT the
editor's `layout` - and, since v2, not an approximation of the poster either. **Everything the
poster draws is computed at publish time**: box positions, font sizes, the bureau crown ellipse,
the length-based name shrinking, the per-card widening. The showcase draws those numbers and
decides nothing.

|             | `layout` (editor)                                | `publication` v2 (showcase)                                  |
| ----------- | ------------------------------------------------ | ------------------------------------------------------------ |
| Coordinates | poster px, 1600 px stage                         | poster px + the `stage` dims, so the consumer scales once    |
| Silhouettes | shape KEYS into `shapes.ts`                      | resolved CSS `border-radius` values                          |
| Unit        | blob + bureau crown + president card + name band | the same, every sub-box resolved                             |
| Members     | re-resolved live on every open                   | frozen: `cards[]` per unit + the directory rosters and lines |
| Palette     | `CARTE_STYLE`                                    | a resolved `style` block                                     |
| Directory   | rendered from the model                          | a resolved panel: rect, heading, zones, rosters              |

**Why v1 was replaced.** v1 published fractions of the frame and the blob box alone - so the
showcase had to invent everything it was not given (where the logo sits inside a blob, how big a
name is) and could only ever be a lookalike. The user's verdict was blunt and correct: only blobs,
logos and names showed up, in the wrong fonts and sizes. Publishing poster pixels plus the stage
dims costs one multiplication on the consumer and makes the copy exact.

**What still joins live:** a unit carries `assoId`, so the name, logo, brand color and contact
email come from `GET /api/public/associations`. A rename or a new logo reaches the live map with no
republish. `colorFallback` carries what the poster printed, for an association that has no color of
its own (Canari seeds one from the id; the showcase seeds from the name, so this had to travel).

**What is frozen, on purpose:** which member sits in which crown slot is an authoring decision
(`selectedBureau`), and so is the roster order, so member names, roles and initials travel in the
payload. **A roster change therefore needs a republish** - the same way a printed poster does.

**A directory entry carries its roster, and the server writes its line** (2026-11-14). Each
`directory.zones[].assos[]` entry is sent as `{ assoId, line, members }`: `members` is
`{ userId, name, role }[]` in PRINT order (by family name - the editor alone holds the name parts).
`sanitizePublishedCarte` stores the roster and DERIVES `line` from it with `directoryLine` in
`published-carte.ts`, ignoring the line sent; the editor's own `rosterLine` (`generator.ts`) prints
the poster and the PDF, and both specs read `directory-line.cases.json` so the two cannot drift.
**A publish whose entry prints a non-empty `line` with no `members` is REFUSED** (`400`,
`CARTE_ROSTER_UNSTRUCTURED`, at WARN): names with no id can be neither checked nor scrubbed by an
erasure, and only an editor older than this change sends one - the editor tells its author to
reload. An entry naming nobody (empty line) needs no roster. The line-only entries ALREADY stored
are served as they are until their map's next publication or the first account erasure, which
blanks them all ([account-erasure](account-erasure.md#the-dispositions-and-why),
[legacy-compatibility](legacy-compatibility.md)). **The
roster is never served**: it holds account ids, and `PosterService.toPublished` strips it
(`publicCarte`), so `GET /api/public/carte` answers `{ assoId, line }` per entry, as it always has.
It exists so the server can CHECK a roster against the membership table and an account erasure can
find a member by id ([account-erasure](account-erasure.md#the-dispositions-and-why)).

**Every map published by an older client reads "changed since publication" after this release.**
The client's fingerprint now covers the roster (`members`) the document carries, so the fingerprint
of what the editor would publish no longer equals the one stored for a map published without it,
even when nothing was edited. That is the intended prompt: one republish stores the roster, after
which the map is checked at every publish and scrubbed by id at an erasure rather than blanked.

**One measurement is duplicated, deliberately:** the directory shrinks its font until the roster
fits its fixed panel. That is a DOM measurement, not a constant, so both sides run the same loop -
and they agree because both measure the same poster pixels (a CSS transform does not change
`clientHeight`) in the same fonts.

**A member card is sized by its name, and both dimensions travel.** `memberCardMetrics` in
`layout.ts` answers three different problems in order, which is why it is one function and not a
constant: a long FULL name wraps over more lines, so it starts smaller (the length ladder); a single
long surname cannot wrap at all, so the font shrinks until that word fits one line; and past a
readable floor, shrinking further is worse than a wider plate, so the CARD widens instead (up to
1.4x, centered on its slot, so it grows symmetrically and nothing else moves). The word width is an
estimate - a per-character-class table for bold Nunito, deliberately pessimistic, since
over-estimating costs a hair of font size while under-estimating breaks a name in two
("WAGHEMACKE / R"). Consequence for the contract: **`photo` is published next to `w`**. A widened
card keeps the same face size as its neighbours, so deriving the photo from the card width - which
the showcase used to do - would enlarge exactly the one member whose name is long.

Built by `frontend/src/lib/carte/publish.ts` (`buildPublishedCarte`), typed and re-validated by
`apps/social-service/src/associations/published-carte.ts` (`sanitizePublishedCarte`). The unit's
geometry lives in `frontend/src/lib/carte/layout.ts` - **not** in `PosterCanvas.svelte` - precisely
because the publisher needs the same numbers the renderer uses.

**No v1 reader exists, and that is a decision.** A stored v1 document cannot be upgraded server-side
(the members and geometry it lacks only exist in the editor, next to live data), so both sides refuse
it: `sanitizePublishedCarte` returns null without `units`, and the showcase omits the map and logs
why. The poster itself lives in `layout`, untouched - one republish is the whole migration.

### The editor can say the LIVE map is older than what is saved

**No existing column answers it.** `publish()` writes the row, so TypeORM's `@UpdateDateColumn`
moves `updatedAt` together with `publishedAt` in the same statement; separating the two would decide
staleness by a millisecond of clock, which this repository refuses. What is needed is durable state
describing the document that actually went live - migration 064's `publicationFingerprint`.

**It covers the layout AND the content** (user, D14). The published document embeds the rosters, so
a member joining an association genuinely does make the live map stale. The badge therefore lights
up for things the author never touched, and that was accepted rather than discovered.

**The client computes it, because the client builds the document.** `fingerprintPublishedCarte()` is
the one implementation, so both sides of the comparison come from the same code; the server stores
what it is given and decides nothing with it. It is a staleness hint, never an access control - a
malformed value is refused rather than stored, so a later comparison can never be decided by junk.

**Null means UNKNOWN, never unchanged.** A poster published before the fingerprint (or with a
malformed one, which was dropped then) has none, and the editor shows nothing rather than claiming
the live map is current. Since `minClientVersion` 1.2.7 a publish body must be `{ carte, fingerprint }`
with a 64-character lowercase hex fingerprint, or it is a 400 - the bare document older builds posted
included.

**It is recomputed when the SAVED state settles**, on load and after each save - never on a pointer
frame. The document carries the background image, which can be several megabytes.

**Nothing republishes on its own.** The badge offers a button; an autosave that reached the portail
would put half-arranged layouts online.

### Opening a project is not editing it, and being live is not a button

Three things the editor got wrong about its own saving, all reported by the user on 2026-09-27
(_"le bouton Enregistrer ne publie pas la nouvelle version En ligne"_).

**An open used to write the project back.** The debounced autosave was armed by a `hydrated` flag
set at the end of the load - which is itself a state change, so the timer was scheduled 4 s later
with nothing edited. It was not harmless: `mergeBubbleLayout` reseeds an association it has never
seen with a RANDOM silhouette, so merely opening a project could persist a shape nobody chose.
**The autosave is now armed by the state DIFFERING from what the server holds**
(`layoutFingerprint` in `carte/editorPersistence.ts`), which an open cannot do by construction.

**The fingerprint must not carry the background image.** It is a data URL of up to 6 MB and it is
recomputed on every pointer frame of a drag, so the image is represented by a COUNTER bumped where
it is replaced or cleared - exact, unlike a length or a hash of its tail.

**A publish could send what the server had never been given.** `handleSave` returned immediately
while a save was in flight, so a publish that "saves first" could sail straight past a running save
and publish the editor's own state. The point of saving first is that the live map can be reproduced
by reopening the project; that guarantee died on the early return. Saves are now serialised
(`createSerialSaver`), a publish WAITS for the one in flight, and it abandons if that save failed.

**Being live is a STATE, so it is not a button.** The green control read "En ligne" and looked like
a status, but one click took the map off the portail - after which the portail shows no map at all.
It is now a status chip that says since when, plus a separate "Retirer du portail" action that
confirms.

**The editor says when the LIVE map is older than what has been saved** (#1149, 2026-09-28).
`updatedAt` cannot answer it - `publish()` writes the row, so TypeORM's `@UpdateDateColumn` moves
with `publishedAt` in the same statement, and separating them would mean trusting a clock by a
millisecond. The durable record of WHICH document went live is `publicationFingerprint` on
`poster_projects`, computed by the client over the document it sends.

### Rules

- **At most one map is live PER SPACE**, and that is a database invariant, not a convention: the
  partial unique index `idx_poster_projects_live_per_space` on `("spaceId") WHERE publication IS NOT
  NULL` forbids a second published row for a space, and a CHECK forbids a live map with no space.
  `publish()` therefore clears the space's previous map and sets the new one inside ONE transaction,
  or it would deadlock against itself; another space's live map is untouched. Two publishes in one
  space are serialised on the space's row (`SELECT ... FROM spaces ... FOR NO KEY UPDATE` first in the
  transaction): the later one replaces the earlier instead of hitting the index with a 500.
- **Every association the document names - unit AND directory line - must be switched on and of
  the space**, or the publish is refused `CARTE_UNIT_OUTSIDE_MAP`.
- **Only a CURRENT member may appear on a map.** An
  editor tab opened before someone left an association - or before their account was erased - still
  holds their card, their roster entry and their bureau pick. Under the space's lock, a publish keeps
  only the cards and roster members whose `(assoId, userId)` is an `association_members` row today,
  re-derives each line from what is kept, and says at WARN how many it dropped; the stored
  fingerprint is then NULL (it described the document sent, not the one stored), which the editor
  reads as "unknown" and answers with an update. A save does the same to each bubble's
  `selectedBureau`, after locking the map's row. One query for the whole document
  (`PosterService.currentMembership`), used by those two paths and nothing else; it reads the
  memberships `FOR KEY SHARE`, so an erasure's uncommitted DELETE is waited for, never read past. A
  line sent without a roster cannot be checked, so the publish is refused `CARTE_ROSTER_UNSTRUCTURED`;
  the editor adopts whatever a save or a publish dropped (`adoptDroppedPeople`), so it does not send
  the same ids again.
- **A roster that failed to load is not an empty roster** (2026-11-14). The editor keeps each
  roster with its load state (`$lib/carte/rosterLoads.ts`: `loading`, `loaded`, `failed`, `stale`),
  typed at the catch; an answer that is not a list is `failed` too. The model is drawn from LOADED
  rosters only. A roster not loaded is shown in an alert naming the association, with its own retry
  (`RosterLoadAlert.svelte`), and is not counted among the memberless associations. While any DRAWN
  association's roster is not loaded, or a switched-on association of the space is missing from the
  catalogue the editor read (read fresh on open, never from the shared five-minute cache),
  publishing, the publication update and the PDF export are refused with a notice naming what is
  missing: both actions go through ONE gate, `runUnlessBlocked`, and the notice is derived from the
  block, so it goes by itself once a retry lifts it. A save is not blocked: it persists the layout
  only, and an association's bureau picks are kept as they were (a failed roster offers nothing to
  untick). **The server checks it too, from durable state**: a directory entry sent with an EMPTY
  roster (`members: []`) for an association that has members in `association_members` is refused
  `CARTE_ROSTER_MISSING` (`400`, WARN, the association ids in the body). The editor marks those
  rosters `stale` and offers their retry - the usual cause is a member who joined after the editor
  opened. A map published with its directory HIDDEN carries no roster, so there the client's refusal
  is the only guard.
- **No public roster carries a review-cohort account** (2026-11-14), and the carte is public. The
  membership check of a publish and a save (`PosterService.currentMembership`) treats such an account
  as a non-member - the predicate the roster route applies, `isInReviewCohort` - so it is dropped from
  the cards, the rosters and the bureau picks, and never counted by `CARTE_ROSTER_MISSING`. The
  roster route marks those rows `reviewAccount` for a caller allowed to see them (the platform
  admin), and the editor leaves them out of what it sends, so a publish has nothing to drop.
- **The payload is re-validated server-side**, field by field, even though the publisher is an
  admin - it is about to be served to anonymous visitors. Unknown keys are dropped rather than
  echoed, geometry is clamped, arrays and strings are capped, and the background must be a
  `data:image/` URL under 6 MB.
- **A `border-radius` is rejected, never escaped.** The published value is interpolated into a
  `style` attribute on another origin, so anything outside `[0-9%./ ]` degrades to a circle rather
  than travelling as-is. Same for colors: hex or null.
- **A publish saves first.** Publishing editor state the server has not persisted would put a map
  online that no reopen could reproduce.
- Publishing is a **button in the editor's top bar**, gated like the rest of the editor
  (`GlobalAdminOrBdeSuperAdminGuard`) and by the map's space (Access, above). The public read is
  `GET /api/public/carte?space=<formation>:<campus>` (for example `ICM:saint-etienne`: the space's
  natural key, the same on every estate, so a consumer names it without knowing an id),
  unauthenticated, 404 when nothing is live for that space, `Cache-Control: public, max-age=300`. A
  malformed `space` is a typed 400 (`PUBLIC_SPACE_INVALID`, the parser shared with the association
  directory: `spaces/public-space.ts`). **Nothing about any space is
  hard-coded here**: the consumer names its space.
- **The call without `space` is a legacy shim**: it answers only while exactly one map is live
  anywhere, logged `[LEGACY] GET public/carte with no space`, and otherwise refuses with a typed 400
  (`CARTE_PUBLIC_SPACE_REQUIRED`). Its removal condition is in
  [legacy-compatibility](legacy-compatibility.md).

### The consumer side

In `../refonte-portail-etu`: `getPublishedCarte()` in `src/lib/canari.ts` (which also gates the
schema version) asks for the space named by `PUBLIC_CANARI_CARTE_SPACE`; unset, it logs and shows no
map - there is no fallback to the legacy call. It is fetched by `src/routes/associations/+page.ts` and drawn by
`src/lib/components/CarteVieAsso.svelte`, above the tiles and on wide screens only. Documented there
in `docs/wiki/architecture.md`.

Three things to know before changing the contract:

- **The showcase draws a `stage.w x stage.h` box and scales it once.** Every published number is used
  verbatim, so a change of unit here is a silent visual break there, not a type error.
- **It self-hosts Canari's fonts** (`@fontsource-variable/nunito` + `/fredoka`, same versions). Text
  set in another family measures differently, so a font change here needs the same bump there.
- **Only the card CHROME is mirrored rather than published** - padding, corner radii, shadows.
  Those are cosmetic constants copied from `PosterCanvas.svelte`; every dimension that a name can
  change (`w`, `photo`, `nameSize`, `roleSize`) travels instead. Redesigning the member card means
  updating both.

Avatars are not in the STORED payload: a card stores its `userId`, the join to the public roster
row. The SERVED carte carries no account id: each card is answered with `avatarUrl`, the photo
address of that roster row ([anonymous-surface](anonymous-surface.md#the-avatarurl-contract)), and
its `userId` is dropped. That also keeps a publication small enough to serve from one row.

## After the release that carries #3526: republish every live carte once

**PREREQUISITE: the release the republication is made on must carry #3542 as well as #3526.** From
#3542 on, the server drops from a publication every account no public roster may carry, whoever
publishes ([rules](#rules)). A carte published before that release keeps its stored document until it
is republished, so the republication is also what brings every live carte under that rule.

**Owed by the lead, once, right after the stable carrying #3526 is in production** (owner,
2026-11-14, [decisions](decisions/owner-decisions-of-2026-11-14.md)). Delete this section when the
checks of step 4 read zero on production.

1. **Why.** A publication stored before #3526 keeps its old shape until it is republished: directory
   entries `{ assoId, line }` with names and no id, and the cards of accounts erased before #3526,
   which no later erasure matches (it searches by id). A publish now refuses a non-empty line-only
   entry (`CARTE_ROSTER_UNSTRUCTURED`) and the first erasure blanks every one that is stored
   ([legacy-compatibility](legacy-compatibility.md)), so a carte left alone loses its directory text
   at the next erasure. One publish by the current editor stores a roster per entry and keeps current
   members only (`keepCurrentMembers`), which closes both.
2. **The list.** A carte is live when its `poster_projects.publication` is NOT NULL (`publishedAt`
   is set with it); its space is `poster_projects."spaceId"`, one live carte per space at most. A
   read-only `SELECT id, name, "spaceId", "publishedAt" FROM poster_projects WHERE publication IS
   NOT NULL` lists them; in the app, `/admin/carte` marks a live map with a globe next to its space, and the editor
   says "En ligne depuis le ...".
3. **The gesture, per carte, in the editor (`/admin/carte/<id>`):**
   - **Who can.** The editor opens a map only for the platform admin (`isGlobalAdmin`, every space)
     or for a member holding `MANAGE_ASSO` in the BDE that governs its space (`listSpaces`,
     `MANAGED_CARTE_SPACES_SQL`); anyone else gets a `404`. **The lead can do it only from an
     account that is one of those** - a platform admin account covers every carte; otherwise the
     gesture belongs to each space's BDE officer.
   - **Open it.** On load the editor never reads the stored publication: it draws from the saved
     layout and the rosters it fetches now (`listMembers`, current members only), so legacy lines and
     erased accounts are simply not in what it would publish. `adoptDroppedPeople` acts only on the
     ANSWER of a save or a publish, removing whomever the server dropped.
   - **Before publishing.** A roster that fails to load is no longer drawn empty: the editor shows
     an alert naming the association with a retry, and refuses the publish until it is loaded (the
     server refuses an empty roster for an association with members too, `CARTE_ROSTER_MISSING`;
     [rules](#rules)). The bar shows "Mettre a jour la publication": every carte published by an
     older client reads as changed, since the fingerprint now covers the roster.
   - **Publish.** One click on "Mettre a jour la publication": the editor saves, then publishes
     (`publishAfterSave`); the live carte is replaced in place.
   - **If it is refused `CARTE_ROSTER_UNSTRUCTURED`** (`carte_publish_refused_roster`, "... Rechargez
     l'editeur puis republiez"): the tab runs a bundle older than #3526. Reload the page
     (a native app: update it, or use the web) and publish again. `CARTE_UNIT_OUTSIDE_MAP` means an
     association of the map was switched off or left the space since: reload, then publish.
   - **If it is refused `CARTE_ROSTER_MISSING`**: an association has members the editor sent as
     nobody (usually someone who joined after the editor opened). The editor does it by itself: it
     marks those rosters stale, names them in its alert with a retry each; retry, then publish. If it
     repeats, the social service's WARN `[CARTE] publish of map <id> refused: CARTE_ROSTER_MISSING`
     carries the association ids.
4. **Verify.** The anonymous document, `GET /api/public/carte?space=<formation>:<campus>` (the
   space's natural key, as above), carries no `members` key anywhere (it never does: `publicCarte`
   strips it) and, after the republish, the stored row has no line-only entry: the two counts of the
   [legacy-compatibility entry](legacy-compatibility.md) (no card or roster member without a
   `users` row; no non-empty line-only entry) read `0` on production. And the stored publication
   names no account outside the current public rosters: every `userId` of its cards and its
   directory rosters appears on the roster of its association as a non-admin member reads it
   (`GET /api/associations/<id>/members`).

## Rendering traps

Each of these was diagnosed the long way once. They are about the preview, the PDF and the
watermark, and none of them fails visibly enough to catch itself.

### Sizing a card to its text

**What must fit a card is the longest WORD, not the whole name.** A name wraps; a word does not, so
shrinking the font until the name fits produces microscopic text on a name that had one long word in
it. Shrink to the longest word first, then widen the card if the name still does not fit.

**A card's `photo` is published, never derived from its width.** Widening a card to fit a name must
not grow the face - the two dimensions are independent, and tying them makes every long name
produce an oversized polaroid.

**`width:X%; height:X%` is not a square.** The two percentages resolve against different axes, so a
`rounded-full` box sized that way renders as a pill on any non-square parent. Size one axis and add
`aspect-ratio: 1`.

**Never hand a positional layout a compacted array.** If entry 3 is missing and the array is
compacted, everything after it renumbers, and the output looks like a correct render of _different
data_ instead of showing the gap - which is the version nobody notices.

### One name size per UNIT, grown until the crown stops it

Two decisions meet in `fitUnitNameSize()`, and both were the user's (2026-09-27, D12 and D13).

**The crown does not grow.** Taking the card text fully out of the unit's scale - the obvious reading
of "make the names readable" - makes the cards collide INSIDE the unit long before they become
readable: at the 0.46 the seed grid uses, the crown's levels are ~94 px apart for a card already
~82 px tall. Growing the crown radii with the text was REFUSED, because a unit keeps the footprint
its author gave it. So the text grows only as far as the cards still clear each other, and the
smallest units land short of the 9.5 pt floor. **That shortfall is the accepted cost, which is why
the function returns a size instead of promising one.**

**One size per unit.** Not one per poster - that would be the size the SMALLEST bubble can take, and
one tiny unit would drag every card on the sheet down. Not one per card either: the per-name ladder
is what printed a long member name at 4.6 px beside a neighbour at 6.4 px in the same crown.

The search is a bisection, not a walk, because it runs for every unit on every pointer frame of a
drag; it is valid because the predicate is monotonic - a larger size only ever grows a card.

**Measured on the 107 cards of the published map (2026-09-28)**, old rule against new:

|           | min     | median  | max      | under 9 pt |
| --------- | ------- | ------- | -------- | ---------- |
| published | 4.42 pt | 6.97 pt | 13.71 pt | 91 of 107  |
| new fit   | 5.73 pt | 9.47 pt | 12.81 pt | 46 of 107  |

95 cards grew, 3 held, **9 shrank - worst loss 2.11 pt**: a president whose crown is full now shares
its size with the crowd around it, and the crowd is what the collision stops. Three units stay under
7 pt, all of them a full crown at a small scale, which is exactly the D12 shortfall named above.

### A floor is a size on PAPER, and a unit's scale is between the two

The poster is printed on A0 and only on A0 (user, 2026-09-27), so `PT_PER_POSTER_PX` = 3370 / 1600 =
**2.106 pt per poster px** and every readability floor in `carte/layout.ts` is stated in poster px
through it. `MIN_POSTER_TEXT_PX` = 4.5 px is ~9.5 pt on the sheet.

**Nothing drawn inside a unit is the size its constant says.** A unit is one CSS
`transform: scale(bubble.scale)`, and the seed range is 0.2 to 0.6 - so a constant of 6 px is 2.8 px
on the poster at the scale most units actually carry. The contact address, at 0.35 x the association
name, printed at **~3 pt**: present, unreadable, and therefore worse than absent. A helper holding a
floor therefore takes the unit scale and divides by it, so the floor is held **on the sheet**.

### An overlap is reported against the INK, and never repaired

`CARD_WIDTH` x `CARD_HEIGHT` is the seed grid's _cell_, and it is mostly empty: two cells cross long
before anything a reader sees does, so a warning drawn on cells is a warning nobody keeps reading.
`unitInkShapes()` returns what is drawn instead - the blob, the crown of member cards, the
president's card - and `findUnitOverlaps()` reports the crossing pairs worst first.

**And it tests the SHAPES, not the box around them (2026-09-28).** The first version compared each
unit's bounding box, which between a curved blob rim and a fan of cards is mostly empty too: on the
dev copy it reported **17** crossings where the user saw none, and the same algorithm run on the
rendered DOM found **one** pair whose ink touches (BDS / Respire, a few px). So each blob is its
`border-radius` silhouette, resolved as CSS does by `borderRadiusCorners()` (four elliptical corners,
the spec's shrink when a side is over-full), each card a rounded rectangle, and the area is COUNTED
on a 2 poster px grid over the two units' common bounds - points inside a shape of EACH unit. The
grid is deterministic, and a crossing under one cell (< 5 pt square on A0) is not one a reader sees.
`unitInkBox()` stays, derived from the shapes, for the one thing a box is for: drawing the flag.

**The card heights it needs cannot be asked of anything.** The DOM sizes a real card, and both
callers (the warning and the published document) run where there is no layout, so
`memberCardHeight()` estimates it from the markup's own constants and the same deliberately
pessimistic `textWidthEm` the card sizing uses. It over-counts rather than under-counts, and it
feeds a WARNING - never a placement.

**Nothing is nudged** (user, D7): moving a unit undoes a placement made by hand, and only the author
knows which of two crossing units should give way. The editor lists the pairs and, on demand,
outlines the boxes it measured.

**The outline is editor-only and is cleared before an export**, for the same reason the selection
handles are: the element captured for the PDF is the live editor stage.

### The directory's line is written ONCE, and prints no role that says nothing

The poster and the published document both print the roster, and each built the line itself - so a
change to one was a change only half the readers saw. `directoryLine()` in `carte/generator.ts` is
the only implementation.

**"(Membre)" is not printed** (user, D5): being in the list already says it, and it appeared ~100
times in 8,200 characters of directory. The directory's font is FITTED to its column, so every
character it does not print is font size the names that matter get back. The test names the spellings
that count as generic - accents and case included.

**An association with nobody on it keeps its place** (user, D10). The editor names those
associations instead, because an empty blob and an empty directory line otherwise read as a broken
render rather than a roster nobody has filled in.

### A capture cannot wait for an animation frame

The directory's font fit ran in a `requestAnimationFrame` inside a `PosterCanvas` effect, and **a
browser throttles rAF in a hidden tab**: the first export measured on 2026-09-27 captured the
UNFITTED 13 px base and three associations fell below the panel and off the page, while the live DOM
later fitted to 8 px. The same throttling is why that export took minutes instead of ten seconds.

The fit is therefore a function in `carte/directoryFit.ts` that **the exporter runs itself, before
the capture**. It is idempotent - it starts from the base size every time - so running it on an
already-fitted poster answers the same thing rather than compounding the last answer. The two boxes
it measures are found by `data-` attributes, which is what lets it be reached from outside the
component that draws them.

**The tab being in the background is still the user's to fix**, so the editor says so while an
export runs rather than leaving a button that looks hung.

`RASTER_SCALE` is 4.5 (user, D8): 1600 x 4.5 = 7200 px over 1189 mm is **154 dpi**, against 102 at
the previous 3. The raster is the export's whole memory and time budget and it grows with the square
of that number - the cost is accepted, and owed a measurement on the dev pre-release.

### The PDF breaks its lines where the browser did

**A width is not a line break, and handing one to jsPDF asks it to guess again.** The vector text
layer used to re-wrap every run with `splitTextToSize`, which measures in jsPDF's own metrics rather
than the browser's. Measured on the production A0 export, 2026-09-27 (the names below are fictional,
of the same shape as the two members' real ones): "Lilian VERNAY--MAZOYER" came
out as "Lilian VERNAY--M / AZOYER", broken mid-word, while the preview - and the raster underneath
the text - showed the browser's own break, "Lilian VERNAY-- / MAZOYER". "Jeanne VALCOURNIERE" went
the other way, set on one line with an empty line where its second should have been. Both are the
same defect: two engines deciding the same question.

**So the break is READ.** A run that wraps is measured character by character with one `Range`, the
boxes are grouped into the lines the browser produced (`groupCharsIntoLines`, kept pure so a test
can pin it - jsdom lays nothing out), and each line is drawn at its own measured baseline, anchored
on its own inked extent so a centred line stays centred. A run that fits one line is measured not at
all and drawn as one string.

**Only a wrapped run pays for it.** Measured on the live poster (31 associations, 326 marked runs):
65 wrap, and measuring all of them takes 25 ms.

**Two traps the measurement has to answer.** A line's text comes from the DOM text node, which holds
the ORIGINAL case, so `text-transform` must be applied to each line or an uppercased run draws
lowercase over an uppercase raster. And the space AT a wrap collapses to no box at all: it belongs to
the line being built, never to a new one, and it is trimmed away rather than drawn.

**A run that wraps and yields no line box is a DEFECT, and it says so** (`searchableRaster:wrapUnmeasured`).
It means the export is about to let jsPDF re-break that text - the very thing this exists to prevent.

### The PDF re-draw anchors to the marked box

`data-pdf-text` goes on the box that **is** the text line. The vector re-draw anchors to the marked
box's TOP and knows nothing about padding or flex centring, so marking a padded wrapper puts the
text high in the PDF while the preview looks right. That combination - correct preview, text sitting
high in the export - is always this.

### The split watermark, and Preflight

**The split watermark is the intended design** (`79645923`). Whole logos side by side was tried on
2026-08-01 and rejected, so do not "restore" it. Contrast is not what makes a band vanish either -
an opaque image covers the plate behind it.

**Markup built as a STRING still lives in the app document**, so the global stylesheet applies to
it. Tailwind Preflight's `img { max-width: 100% }` clamped a band image to its window and pushed
every negatively-offset band out of view. Any image deliberately sized larger than its own container
needs `max-width: none` pinned on it.

**A probe page is not the app.** Reproducing app markup in a standalone page silently drops every
global rule, so it can confirm that the markup is right but can never clear it. Measure the LIVE
DOM instead - a computed width that contradicts the inline one names the culprit in one call.

### A hidden `<img>` is still an `<img>` to the rasteriser

**snapdom substitutes every `<img>` it cannot inline with its own box - a `display:none` one
included.** The substitute is an in-flow grey rectangle whose text is the literal string `img`, and
it carries none of the original's inline style, so a `position:absolute` overlay comes back as a
sibling in the flex row. That is exactly what a member with no photo exported as: `img` in a grey
box, shouldering their own initials off centre, on the poster AND on the trombinoscope, while the
on-screen preview was correct. Two things fix it and both are in: the call site **removes** the
element on `error` (a node that is gone cannot be substituted), and `rasterizeElementToCanvas`
passes `placeholders: false`, so anything it still cannot inline - a cross-origin favicon, a dead
logo URL - becomes an invisible spacer instead of printed prose. What that option now swallows is
logged once per export (`pdfRaster:missingImages`), and only for a node still in the tree: a member
with no photo is a KNOWN absence, not a missing asset.

**Measured in Chrome, not argued** (2026-08-27, one member card - relative box, initials span,
absolutely-positioned `<img>` on a 404 - serialised with `snapdom.toRaw`): hidden + placeholders on,
the SVG contains the literal `>img<`; hidden + `placeholders: false`, gone; removed, gone with
placeholders either way. The initials survive in all four. Both halves of the fix are therefore
independently sufficient, and they are both in on purpose - removal answers the KNOWN absence, the
option answers everything else.

**And the rasteriser may never assign `img.onerror`.** The property has ONE slot and it belongs to
the call site. Waiting for images by assigning `img.onload` / `img.onerror` destroyed the
trombinoscope's own handler - it builds its cards microseconds before exporting, so its avatars are
always still loading when the wait begins, and a 404 avatar lost the very handler that reveals the
initials behind it. `addEventListener` with `{ once: true }`, always.

### Where a constant belongs

A constant the publisher needs cannot live in `PosterCanvas.svelte`: unit geometry belongs in
`layout.ts`, which both the editor and the publisher read. And a debug slider whose panel has been
removed still ships - fold its value back into a constant, or it rots as plumbing nothing drives.

## Reuse map

- `frontend/src/lib/utils/pdfRaster.ts` - rasteriser (as-is). Owns `placeholders: false` and the
  missing-image log for all three exports.
- `frontend/src/lib/utils/trombinoscope.ts` - bubble/polaroid HTML + jsPDF pattern.
- `frontend/src/lib/utils/calendarExport.ts` + `calendarThemes.ts` - theme presets, scrim,
  block-shadow, multi-page split.
- `frontend/src/lib/associations/api.ts` - `Association` / `AssociationMember` types.

## Open questions / gotchas

- Poster projects can grow large (many bubbles + data-URL background) - store background as
  a media reference rather than inline if size becomes an issue.
- The printed poster's charm is hand-placement; the auto-layout in P1 is a starting grid,
  not the final look - the editor (P2) is where it gets its character.
