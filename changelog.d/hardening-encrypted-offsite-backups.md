### Changed - the offsite copy of the database archive is encrypted before it leaves the host

The nightly archive is encrypted with a public gpg key before it is copied offsite, the private key being held off the host, so a stolen offsite copy gives nothing; the local copy stays plain. With no usable public key the offsite copy is refused, never sent in clear. Restore decrypts with the off-host key ([backup](docs/wiki/infrastructure/backup.md#encrypted-offsite-copy-2026-12-24)).
