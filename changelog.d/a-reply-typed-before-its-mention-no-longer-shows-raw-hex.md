### Fixed - a reply to a reply showed `text@[64 hex]` instead of a mention

The reply box put the caret before the pre-filled mention and the renderer refused a token glued to a word; the caret now lands after the prefill and one token grammar is read everywhere, stored comments included ([posts](docs/wiki/frontend/modules/posts.md#the-caret-after-the-prefill-and-one-token-grammar-2026-11-30)).
