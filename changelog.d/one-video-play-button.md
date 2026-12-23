### Fixed - a video shows one play arrow, never the engine's grey one as well

The shared-media tiles, the composer's picked-video preview, the trim preview and the reel editor drew the Android WebView's own grey play button (or the engine's start button) before their first frame, next to or instead of Canari's white one. Those elements now stay transparent (or carry the transparent poster) until a frame exists, and the engine's start and overlay buttons are hidden by CSS.
