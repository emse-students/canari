# Storage and retention - audit of 2026-10-11 (summary)

The read-only measurement of the production host (disk, volumes, logs, backups, cron) is kept in the
operators' private notes: it maps a shared host. The model and history are in
[storage-forecast](storage-forecast.md), the backup scheme in [backup](backup.md), the image prune in
[docker-prune](../../../infrastructure/docker-prune/README.md).

## 1. The host disk

Disk pressure on the shared host is real. Reclaimable space is mostly dangling images from the
eight Canari services, about two gigabytes per deploy generation; nothing is installed on that host
to reclaim it without the DSI's written agreement ([durable-rules](../durable-rules.md)).

### Logs

Canari containers are capped by size (`json-file`, `max-size 10m`, `max-file 3`), a SIZE bound and
not an age one; the privacy policy's 90 days are reported daily for live logs and enforced on the
deploy-log archive since 2026-10-16 ([logging](logging.md#the-90-day-ceiling-2026-10-16)). Host-level
logs and co-tenant containers are the host owner's to bound
([dsi-log-retention-request](dsi-log-retention-request.md)).

### Why the nightly dump grew

Measured 2026-10-24: one table, `queued_message`, and in it one community key group's queue
([backup](backup.md#why-the-archive-went-from-80-mb-to-700-mb-2026-10-13)).

## 2. What was measured, and what is still UNMEASURED

**The media index by class, measured on production 2026-12-06** (aggregates,
[media-retention-2026-12-06](../decisions/media-retention-2026-12-06.md#what-production-measures-aggregates-2026-12-06)):
3.14 GB in 1,952 objects - ephemeral chat 1.27 GB, reels 1.13 GB, archive 0.68 GB. Per uploader: median
9 MB, p90 50 MB, max 320 MB. About 1 GB a month of chat intake. Nothing has aged out at 90 days yet; the
first wave is expected around February 2027. Garage keeps three replicas, so the raw disk is three times
these figures.

**What the reclaim measures from now on** (owner, 2026-12-09, [media-service](../services/media-service.md#reclaiming-stored-media-reliable-deletes-and-two-reconcilers-owner-2026-12-09)):
every run of the public-image reclaim, the orphan reconciler and the classification pass (`scope: "all"`)
writes a count and a byte total to the log in dry-run, so the share of reclaimable data is read, not
guessed. Object backups keep about two months (14 daily, 8 weekly), decided 2026-12-09.

**Still unmeasured**: the real size of the container runtime's directory, and the automatic-cleanup
inventory with the last run of each.
