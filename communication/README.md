# communication/ - Canari's reusable communication material

The sources and final visuals Canari hands to people outside the repository's readers: a campus
screen, a poster, an alumni kit. The index of ALL communication material in the repository (stores,
screenshots, logos, tutorials included) is [docs/wiki/communication.md](../docs/wiki/communication.md).

| Folder | What it is | For whom | Language |
| --- | --- | --- | --- |
| [campus-screens/](campus-screens/) | 16:9 screen visual (1920x1080) and A4 portrait poster (same ratio as A3), with their HTML sources and the QR code to `canari.emse.fr` | students and staff on campus (projected screens, printed poster) | French |
| [alumni-kit/](alumni-kit/) | ready-to-post visuals per service (square, story, LinkedIn preview), copy-paste texts, logos, a QR code to the Portail's `/alumni` page | alumni of the school, via the alumni association and social networks | French |

## Rules

- The visuals and texts are user-facing copy: they stay French and are not run through Paraglide.
- Figures in the alumni kit were measured in production on **2026-12-11**, rounded down. Re-measure
  before reusing them later.
- Nothing here may show a real person (face, name, message, profile) or production data. Three story
  visuals that embed such a screen (`sky-story`, `migallery-story`, `ecosysteme-story`) and the kit's
  PDF and screen captures are kept out and live in the private notes.
- Fonts in `campus-screens/assets/` are Fredoka and Nunito (variable, latin subset), both under the SIL
  Open Font License 1.1, so redistributing them here is allowed.

## Regenerating

There is NO package.json, workspace or lockfile in this folder on purpose: CI would otherwise have to
install it. The three scripts import pinned versions inline (`qrcode@1.5.4`, `jsqr@1.4.0`,
`pngjs@7.0.0`), which bun fetches on first run with `--install=fallback`; any change to a pin is a
conscious edit of the import line. Run from the script's own folder.

```sh
# campus-screens: QR code, then the renders with headless Chrome (outputs are byte-identical to the committed files)
cd communication/campus-screens
bun --install=fallback qr.mjs                       # assets/qr.png + assets/qr.svg
chrome --headless --hide-scrollbars --window-size=1920,1080 --screenshot="$PWD/canari-ecran-1920x1080.png" "file://$PWD/landscape.html"
chrome --headless --hide-scrollbars --window-size=2480,3508 --screenshot="$PWD/canari-affiche-A4-portrait.png" "file://$PWD/poster.html"
chrome --headless --no-pdf-header-footer --print-to-pdf="$PWD/canari-affiche-A4-portrait.pdf" "file://$PWD/poster.html"
bun --install=fallback decode.mjs assets/qr.png     # proves the QR still decodes to the target URL

# alumni-kit QR codes (written to a visuels/ folder next to the script)
cd communication/alumni-kit/source
mkdir -p visuels && bun --install=fallback make-qr.mjs && bun --install=fallback make-qr-alumni.mjs
```

`alumni-kit/source/index.html` is the kit's single-page source (texts, figures, layout). It loads its
screen captures from a `captures/` folder that is not in the repository (production data), so it renders
without those images only; the final visuals in `alumni-kit/visuels/` are the product.

## Contents

- `campus-screens/`: `landscape.html` (screen), `poster.html` (A4/A3), `common.css`, `assets/`
  (icon, QR, two fonts), `canari-ecran-1920x1080.png`, `canari-affiche-A4-portrait.{png,pdf}`,
  `qr.mjs`, `decode.mjs`.
- `alumni-kit/`: `LISEZ-MOI.txt` (what is in the kit and the access rules), `textes.md` (every ready-to-copy
  text), `visuels/` (18 PNG: canari, cercle, miconnect, portail in square, story and LinkedIn; migallery and
  sky and ecosysteme without the story format), `logos-et-qr/` (logos of the five services, store badges,
  QR to `/alumni`), `source/`.
