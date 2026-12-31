### Changed - a post with several media prepares the next one while the current one uploads

The publish queue now resizes, encodes and thumbnails media N+1 during the upload of media N (one ahead, upload order, Pause, Retry and Delete unchanged), and `tools/photo-quality-measure` measures the photo size and quality settings the owner will compare; nothing about the photo quality changed ([posts](docs/wiki/frontend/modules/posts.md#what-a-post-sends-measured-2026-11-06-local-estate-desktop-chrome)).
