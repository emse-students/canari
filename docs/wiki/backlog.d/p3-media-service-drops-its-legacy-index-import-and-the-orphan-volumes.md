## P3 - media-service drops its legacy index import, the `media_meta` mount and the orphan volumes

target: 1.9.0

Slice 5 stopped every write to `media_meta/media_metadata.json` but kept a READ-ONLY import of it,
because production had never run slice 1 and its first boot after the stable must still import the
pre-Postgres file once ([slice 5](../services/media-service.md#slice-5-the-flip-built-2026-12-07)).
Once the stable carrying slice 5 has run on production, delete: the import and merge code in
`media-index.ts`, the `media_meta:/app/media_meta:ro` mount in the three compose files, the `snapshot`
mark read, and the backup scripts' `media_meta` archive (with `backup-sources.test.sh`).

Also owed, and only with the user's yes (a host volume removal): the orphan named volumes
`live_segments` and `media_upload_sessions` that slice 5 stopped mounting stay on each host until an
operator prunes them.
