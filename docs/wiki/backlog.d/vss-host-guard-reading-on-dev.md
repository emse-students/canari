## P2 - Reading owed - the VSS routes answer on the canonical name only, on dev (2026-12-19)

target: 1.12.1
reading-bucket: C
reading-when: next-alpha
reading-procedure: On the first 1.12.1 pre-release served by dev, one anonymous `curl -s -o /dev/null -w '%{http_code}' https://dev.canari-emse.fr/api/public/vss/dispositifs` answers 200; then, read-only on the shared host, the same path on dev's loopback port with `-H 'Host: canari-emse.fr'` answers 404 (never a Host override through the edge, which would route it to production). PASS = 200 then 404.

Built in the switch-on pull request: `VssEnabledGuard` answers a 404 on any host but `FRONTEND_URL`'s
hostname ([decision](../decisions/2026-12-19/vss-switched-on-in-production-without-a-scheme.md)). The
production half, one request after the stable deploys, is in
[the scheme's entry](vss-reporting-scheme.md).
