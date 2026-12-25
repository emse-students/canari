# Published web build hashes (for experts)

Owner, 2026-12-24, decision (c) of the [hardening decisions](../decisions/2026-12-24/hardening-decisions-of-2026-12-24.md):
the web client is code the server hands a browser on every visit, so an expert must be able to check
that what a server serves is what CI built. **Nothing is shown to an ordinary user**: no banner, no
step, no restriction of web messaging (charter principles 1 and 7). The file exists for whoever looks
for it.

## What is published

Every release (pre-release or stable) carries one asset, `web-build-hashes.txt`, in `sha256sum` format:

```
<64 hex>  <path relative to the site root>
```

It lists every file nginx serves for that build: `frontend/build/client` overlaid by
`frontend/build/prerendered`, in the order `Dockerfile.frontend` copies them (a prerendered file wins),
dotfiles included (`.well-known`). Sorted in code-unit order (exact for the ASCII names a build emits), LF line ends, so the same build always gives the
same bytes. **Not in it:** the server-rendered HTML pages (computed per request, so no stable hash) and
the on-device transcription kit (staged later, pinned by its own manifest). Every script and style a
page loads IS in it.

A pre-release and the stable that ships it are built separately, each for its own estate (the backend
origin is baked into the bundle), so each release has its own file. Compare against the release whose
version the estate runs.

## How an expert compares

1. Download `web-build-hashes.txt` from the release page of the version the site runs
   (`gh release download <tag> -p web-build-hashes.txt`).
2. Fetch a served file and hash it, for example one entry of the list:

   Use curl without `--compressed`:

   ```sh
   curl -s https://<site>/_app/immutable/<file> | sha256sum
   grep ' _app/immutable/<file>$' web-build-hashes.txt
   ```

3. To check every file at once, loop over the list (fetching each path from the site root,
   with no `--compressed`, so the bytes are the stored ones) and compare. A file the site serves that the
   list does not name, or a hash that differs, is the thing to report.

One value for the whole build: `sha256sum web-build-hashes.txt`; the release run prints it in the
`Web build hashes` job log.

## How it is built

- `tools/web-build-hashes/manifest.mjs` (tested by `manifest.test.mjs`, in `make test-ci-scripts`)
  computes it; it refuses a missing or empty tree rather than publish an empty manifest.
- `build.yml`, job `build-frontend`, runs it on the tree it just built and uploads the `web-build-hashes`
  artifact.
- `release.yml`, job `web-hashes`, downloads it and attaches it to the release with the app token.
  Nothing depends on that job, so a failure there never holds an estate or a store arm.

## What it does not prove (left out on purpose)

The list is published beside the code it describes, so it proves the served bytes match CI's build, not
that CI's build is honest; a stronger chain (a signature, a transparency log) is not built, and no
client-side check is shipped, by decision: nothing may reach the ordinary user.
