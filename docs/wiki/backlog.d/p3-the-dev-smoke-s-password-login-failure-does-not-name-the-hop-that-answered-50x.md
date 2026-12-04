## P3 - A dev smoke failure on the password-login flow cannot say which hop answered HTTP 50x

target: 1.9.0

_2026-12-05: moved to 1.9.0 when 1.8.7 shipped._

The dev smoke (`.github/scripts/smoke-login.mjs`, `runFlow`, the `SmokeError` of kind `flow`) failed once on `v1.8.7-alpha.2` (run 47392614539, 2026-12-04 18:13Z) with `the password-login flow executor answered HTTP 50x`, 25 s after the step started; a rerun passed. The identity provider it reaches is the production one (dev client sits on the shared instance), and the failure line carries only the status, so it cannot tell the provider answering an error from a gateway or proxy (502, 504) in front of it. A 25 s answer suggests a timeout at a hop, not the application, but nothing recorded says so.

**What closes it:** the failure line carries, for the request that failed, the status code, the elapsed time of THAT request, and the response headers that separate the hops (a server/via header, the edge's request or ray id, any upstream-status or retry hint), read from an allowlist of header names - never cookies, tokens, request bodies or secrets - so the next failure names its hop. **No blind retry:** a retry would hide the very event this is meant to name; if a retry is ever wanted it is a separate decision with its own rate measured. Pin it in the smoke's own test with a stub server answering 502, 504 and 500 with distinct headers and asserting that each failure line names its hop. Generic wording only in the line and the test: no host names.
