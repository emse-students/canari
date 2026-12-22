# Storage and retention (summary)

The read-only measurement of the production host (disk, volumes, logs, backups, cron) is kept in the operators' private notes: it maps a shared host. The model is in [storage-forecast](storage-forecast.md), the backup scheme in [backup](backup.md), the image prune in [docker-prune](../../../infrastructure/docker-prune/README.md).

## The host disk

Disk pressure on the shared host is real. Reclaimable space is mostly dangling images of the eight Canari services (about two gigabytes per deploy generation); nothing is installed on that host to reclaim it without the IT department's written agreement ([durable-rules](../durable-rules.md)). No new container goes on it until they extend the disk ([host-updates](host-updates.md#the-root-disk)).

## Logs

Canari containers are capped by size (`json-file`, `max-size 10m`, `max-file 3`), a size bound and not an age one; the privacy policy's 90 days are reported daily for live logs and enforced on the deploy-log archive ([logging](logging.md#the-90-day-ceiling)). Host-level logs and co-tenant containers are the host owner's to bound ([dsi-log-retention-request](dsi-log-retention-request.md)). The nightly dump's size is dominated by one table, `queued_message` ([backup](backup.md)).

## Media

Garage keeps three replicas, so raw disk is three times the object bytes. Chat intake is about 1 GB a month; media have retention classes (ephemeral chat, reels, archive; [media-retention](../decisions/media-retention-2026-12-06.md#what-production-measures-aggregates-2026-12-06)), and ephemeral entries age out after 90 idle days. Object backups keep about two months (14 daily, 8 weekly). Every run of the public-image reclaim, the orphan reconciler and the classification pass (`scope: "all"`) writes a count and a byte total to the log in dry-run, so the share of reclaimable data is read, not guessed ([media-service](../services/media-reclaim-and-erasure.md#reclaiming-public-images-and-vault-documents-deletes-are-reliable); switching them on: [media-reclaim-switch-on](../runbooks/media-reclaim-switch-on.md)).

**Still unmeasured**: the real size of the container runtime's directory, and the automatic-cleanup inventory with the last run of each.
