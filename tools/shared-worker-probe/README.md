# shared-worker-probe

What a `SharedWorker` may do in the engine that opens the page: a nested `Worker`, IndexedDB, Web
Locks, WASM, a `WebSocket` and a `fetch` carrying an `HttpOnly` cookie, OPFS, two builds of one
worker under the leader lock, and whether a closed worker's lock is granted to a queued tab (the
death proof). The results and what they decided are on
[mls-shared-worker](../../docs/wiki/frontend/mls-shared-worker.md#what-was-measured-the-spike-2026-12-06).

```sh
bun tools/shared-worker-probe/server.mjs
```

Open `http://localhost:8787/` then `http://localhost:8787/death.html` in the engine to probe, in a
fresh profile. Each page POSTs its findings to the server, which prints one `REPORT {...}` line per
page; nothing is read off a screen. Headless Firefox works
(`firefox -headless -no-remote -profile <empty dir> http://localhost:8787/`).
