### Changed - the mail relay is on on dev, off on production

`MAIL_RELAY_ENABLED` is computed per estate by `render-env.sh`: `true` on `dev.canari-emse.fr` (the
Android new-mail watch is recorded there for Google Play's `FOREGROUND_SERVICE_SPECIAL_USE`
declaration), `false` on production until RENATER's per-IP limits are settled
([mail-client](docs/wiki/mail-client.md), D12). The register (C33) now names the TLS record counts of
the relay's connection log.
