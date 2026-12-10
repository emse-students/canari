# The feed has no search row

Owner, 2026-12-09: "Loupe seule dans le fil, barre dans les autres, elles n'ont pas le meme role".
Pull request 4618 had put a `SearchRow` above the Fil's tab row; on a phone the tab row cancels the
column's top padding as if it were first, so its pill covered the bottom of the field. The row is
removed: the magnifier, on both phone (app header) and desktop (feed heading, one shared `SearchLinkButton`) (and `/`, Ctrl/Cmd+K) is the feed's entry to search, and the tab
row is the first element again. Discussions and Mail keep their `SearchRow` (their field filters in
place). Mechanism: [universal-search](../../frontend/universal-search.md).
