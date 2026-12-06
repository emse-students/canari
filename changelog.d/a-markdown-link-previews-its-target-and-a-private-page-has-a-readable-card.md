### Fixed - a link written as a markdown link previews its target, and a page with no metadata is drawn as its host

A post holding `[https://x](https://x)` drew a card titled with the glued pair; the preview now reads the link's target, and a page that answers no metadata shows its host with the path as a muted line, never the query string; the server's preview cache is keyed by a digest ([the rule](docs/wiki/frontend/modules/posts.md)).
