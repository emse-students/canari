### Changed - associations, chat, sidebar, messages, live and notifications use the shared controls, and one empty state

261 hand-drawn buttons and fields in 80 files became `ui/Button` and `ui/Input` (the raw-controls ratchet went from 639 to 378 controls and 199 to 120 files). One `EmptyState` now draws the 404, the payment success and cancel pages (a cancelled payment no longer shows the red cross) and the empty lists, held by a new ratchet ([entry](docs/wiki/backlog.d/ui-layout-shell-empty-state-back-pattern-and-copy.md)).

A pending file without a thumbnail in the chat composer (a freshly prepared video) now gives its remove cross, its icon and its name each their own row instead of drawing them on top of one another, with the video's placeholder behind when the entry carries one.

A class defined only in a component's scoped style is refused when handed to a child component (`scopedClassOnComponent.test.ts`); the live chat glass it broke is global again.
