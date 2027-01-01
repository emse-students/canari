# live-swarm - the headless viewer swarm for lives

[live-scaling](../../docs/wiki/frontend/modules/live-scaling.md) stage 0 (i): N viewers of ONE running
live, each doing what the app's player does (one key read, then a manifest poll with the chat block at
the interval the server tells), and the figures the CLIENT can read. It is the instrument that gives the
before and after of every step of
[the viewer cap entry](../../docs/wiki/backlog.d/lives-replay-chat-cap-and-polling.md): the lease gate
(F2), the shared tail (F3), then stage 3.

It never runs by itself, and **only against a dev or local estate**: `stats.mjs` refuses any other host
before a request is made, with no flag to lift it. Not in a loop, and not large: a burst from one address
is what the edge bans.

## Running it

```sh
LIVE_SWARM_TOKENS_FILE=<file, one access token per line> \
  bun tools/live-swarm/swarm.mjs --base https://dev.<domain> --live <liveId> \
  --viewers 24 --seconds 60 --ramp 10 --out run.json
```

- The tokens file lives OUTSIDE the repository; tokens are never argv. The live is one a test
  broadcaster is running on dev (`tools/live-bench` injects one, [README](../live-bench/README.md)).
- **A seat is per ACCOUNT.** With fewer tokens than viewers the accounts are shared: the polls are as
  many as asked (the load on the manifest is real) but the seats, hence the viewer count and the told
  poll tier, are those of the accounts. The report says so in `notes` and in `accounts`.
- `--viewers` is bounded to 500; `--ramp` spreads the arrivals (default 10 s).

## What it reports (client side)

`polls`, `pollsPerSecond`, `okLatencyMs` (p50 / p95 / p99 / max of answered polls), `statuses`
(a `503` is `LIVE_FULL` or `LIVE_SEATS_UNAVAILABLE`; `0` is a transport failure), `pollAfterMsTold`,
`maxViewersSeen`, `keyReads` and `keyFailures`.

## What it cannot see, and where to read it

The server side of the entry's list - social-service CPU, pool wait, Redis scripts per second - is read
next to the run, on the estate that serves it: `docker stats` and the pool's own log on a local estate;
on dev, whatever the lead's read-only access shows (never a change to the host). The latency the swarm
reads includes the network between the swarm and the estate, so a before/after is only comparable from
the same machine over the same path.
