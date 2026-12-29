## P2 - Presence push does not reach the web page: the shared worker has no presence sink

target: 1.12.6

On the web the MLS service runs in the shared worker (`mlsHost.sharedworker.ts`), which has no presence sink (`presenceSink.ts`, registered only by the page's `presenceStore`). A presence push frame (`presence.snapshot`, `presence.edge`) arriving on the worker's gateway socket is therefore dropped with a debug line, and only the 10 s HTTP poll answers. Push takes effect only where the service runs in the page (Tauri). Context: [chat-gateway-presence](../services/chat-gateway-presence.md).

**Fix:** forward the worker's presence frames (and the hello capability, with a way for the page to send `presence.watch` back over the worker's socket) to the page sink over the existing worker-to-page channel.

**Done when** a web tab shows a presence change without waiting for the poll, proven by a test.
