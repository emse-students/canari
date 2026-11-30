### Fixed - a reply to a reply showed `text@[64 hex]` instead of a mention

The reply box focused with the caret before the pre-filled `@[id]`, so the typing glued itself to the token, and the renderer's lookbehind then refused to draw a glued token while the server notified the person anyway. The caret now lands after the prefill, and the renderer reads the same grammar as the server and the other parsers; stored comments are fixed with no repair.
