# tinyasr, vendored

Telegram's TinyASR speech recogniser, **Apache-2.0** (`LICENSE`, `Cargo.toml`), copied from
`github.com/dkaraush/tinyasr` at commit `c2e03f26442ab2e4b9e14c3919a85eede2f86d84` (2026-12-29, the
commit that moved the project from GPL-3.0 to Apache-2.0): `src/`, `Cargo.toml`, `LICENSE`.
The ONE difference (besides line endings, normalised to LF by git) is the `[lints.rust] dead_code = "allow"` table appended to `Cargo.toml` (an unused field
of upstream would otherwise print a warning on every build); the sources are otherwise identical.

**Why a copy and not a git dependency**: the upstream repository is 2 GB (every model pack is in its
git history), and a git dependency makes every CI cache miss and every phone build fetch all of it.
The crates.io release `0.1.0` is an older API (library version 9) and predates the licence change, so it
is not what the packs of the manifest were measured with.

**Not copied**: `models/` (the packs are downloaded and hash-checked at run time, see `src/kit.rs`),
`web/`, `include/`, `benchmark.*`, `README.md`.

**Updating**: copy the same files from a new upstream commit, change the commit above and the packs'
SHA-256 in `frontend/src/lib/transcription/assets.manifest.json` together (a new engine version reads
new pack formats), and re-run the plugin's tests. Do not edit the sources here, and re-append the lints table.
