## P3 - media-service drops its legacy index import, the `media_meta` mount and the orphan volumes

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.9.1; 1.10.0 holds in-flight work only)._

_2026-12-07: moved to 1.9.1 - it can only start once the 1.9.0 stable carrying slice 5 has run on production._

Slice 5 stopped every write to `media_meta/media_metadata.json` but kept a READ-ONLY import of it,
because production had never run slice 1 and its first boot after the stable must still import the
pre-Postgres file once ([slice 5](../services/media-service.md#slice-5-the-flip-built-2026-12-07)).
Once the stable carrying slice 5 has run on production, delete: the import and merge code in
`media-index.ts`, the `media_meta:/app/media_meta:ro` mount in the three compose files, the `snapshot`
mark read, and the backup scripts' `media_meta` archive (with `backup-sources.test.sh`).

Also owed: the orphan named volumes `live_segments` and `media_upload_sessions` that slice 5 stopped
mounting. **The owner said yes to removing them (2026-12-07)**: on dev once an alpha carrying slice 5
has deployed there, on production once the 1.9.0 stable has. Remove ONLY those two names (an
allowlist), after `docker volume inspect` shows no container using them.
