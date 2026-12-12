# Media backups keep about two months, no monthly snapshots (owner, 2026-12-09)

Asked directly whether object backups should keep monthly snapshots, the owner answered: **"Oui, 2 mois"**.

## The decision

1. Media (object) backups keep **14 daily and 8 weekly snapshots, and no monthly ones** (`RESTIC_KEEP_MONTHLY` default 0 in `infrastructure/backup/backup-objects.sh`).
2. A file deleted from the app therefore leaves the backups in **about 2 months**, and the privacy policy and the register say exactly that.
3. The next prune (`restic forget --keep-daily 14 --keep-weekly 8 --keep-monthly 0 --prune`) **may delete the existing monthly snapshots**. The owner approved that deletion.

## Why

- Charter principle 1 ([your messages are yours](../../../principes.md)): a user who deletes a file or an account must see it gone from backups in a bounded, stated time. Six monthly points kept it for about 6 months.
- Charter principle 2 ([the essential is never lost](../../../principes.md)): the 14 daily and 8 weekly points still cover a recovery after an accident, so nothing essential is lost by dropping the monthly tier.

## To verify before the next prune

- Verify that the host env does not pin `RESTIC_KEEP_MONTHLY` (the script default is 0; a pinned value would keep the monthly points).
- The next prune may delete the existing monthly snapshots; that is the decision.

## Where it is written

- Mechanism and numbers: [backup](../../infrastructure/backup.md).
- Public statement and the processing entries (C6, C16, C35): [register of processing](../../compliance/register-of-processing.md), mirrored by the privacy page.
- The sibling retention decision (chat files, device cache): [media-retention-2026-12-06](../media-retention-2026-12-06.md).
