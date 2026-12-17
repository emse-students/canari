### Security - MiConnect's database runs PostgreSQL 18.7; busybox `CVE-2026-38754` is settled

MiConnect's PostgreSQL moved from 18.6 to 18.7 on 2026-12-17, with sign-in cut for about 5 seconds
([how](docs/wiki/infrastructure/authentik.md#moving-the-postgresql-build-same-major)). The web image takes the
fixed busybox; the upstream images without a fixed build are allowlisted with the reason.
