### Fixed - an animated WebP or APNG leaves without its EXIF, XMP and text chunks

Both were sent as they were, because a canvas keeps one frame. An allowlist rewriter now keeps only the chunks that draw them (frames and timing intact) and refuses a cut or hostile file ([the rule](docs/wiki/frontend/modules/chat.md#a-picture-is-always-re-encoded-and-one-that-cannot-be-is-refused-2026-11-29)).
