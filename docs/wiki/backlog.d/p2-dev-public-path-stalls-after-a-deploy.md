## P2 - A read of dev's landing page through the public path stalled for 10 s right after a deploy

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.2; 1.10.0 holds in-flight work only)._

_2026-12-05: moved to 1.9.2 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

On 2026-11-29 the release run of `v1.8.4-alpha.2` failed its dev deploy at `deployed-wasm-check.mjs`: the
step lasted exactly 10.1 s, which is its one read of `/` timing out. Measured afterwards, read-only:

- The deploy's own health checks passed before it (frontend-ssr healthy from 15:40:56Z, the static
  frontend answered the deploy's `curl` in 14 ms at 15:41:30Z), so the deploy did declare the estate
  ready, by a path that goes straight to the containers.
- The failed request appears in NO log behind the host proxy: neither the frontend nginx (no line, not
  even a 499 for the abandoned request), nor frontend-ssr, nor the edge relay (no error line; its
  access log is off). The stall was therefore upstream of the frontend: Cloudflare, the tunnel, the
  relay or the host proxy (whose log this account cannot read).
- Now, uncached `/?x=<ts>` reads answer in 0.2-0.6 s from a workstation and 0.2 s from the host itself,
  so a cold SSR render is not what took 10 s.

What is open: which hop stalled. The check now makes ONE attempt (30 s), and on failure prints the
`server`, `cf-ray` and `cf-cache-status` headers, the status, the title and the elapsed time, so the
next occurrence names the hop. Pick this up on the next failure of that step: with the `cf-ray` the
Cloudflare side can be read, and with the time the host proxy's log (readable by the host's owners).
A retry was rejected on purpose: it would hide the stall ([cicd](../cicd.md)).
