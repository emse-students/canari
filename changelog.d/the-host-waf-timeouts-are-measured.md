### Documented - the host WAF's timeouts are measured and are not the app's

Its local decision service times out about 13 times a day and the WAF fails open, so nothing of Canari is refused ([host WAF](docs/wiki/infrastructure/host-waf-body-limit.md#the-wafs-own-timeouts-are-the-hosts-not-the-apps-measured-2026-12-14)).
