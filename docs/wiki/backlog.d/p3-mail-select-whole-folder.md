## P3 - Mail: select the N conversations of the whole folder

target: 1.10.1

_2026-12-09: planned `1.10.1`: `1.10.0` holds in-flight work only (was `1.10.0`)._

"Tout selectionner" selects the conversations LOADED ([mail-client](../mail-client.md#the-usual-tools-2026-12-08)). Offering "Selectionner les N conversations du dossier" needs ONE deterministic call acting on a folder's conversations, and Zimbra has none: `ConvActionRequest` takes ids, `FolderActionRequest` offers `read` and `empty` only. A loop that pages every id first was refused (non-deterministic on a large folder, and a half-done act on failure).

Missing, and what would lift it: a relay or Zimbra route acting on a search query (`SearchActionRequest`-like) or a folder id with an op, with a test that a 5000-message folder moves in one request. Until then the bar says only the loaded rows are selected.

Also skipped: an undo for the Suivis (flagged) view, which has no single folder to return to; a per-message undo of a permanent delete.
