## P2 - A new device stranded in many groups is admitted only a few at a time in the background

target: 1.12.0

Found by step 2 of the [WP-W4 reading](../device-readings-wp-w4-2026-12-19.md) (Mi 9T, dev, 2026-12-19). A device signed in as new was waiting in 42 groups; the Mi's background admissions (`processWelcomeRequestBackground`, driven by envelope wakes) accepted 6 of 42 in the best run. The rest ended in:

- `409 epoch_mismatch` from stale local state ("built on base N, the group is at N+4 - the Add is cleared, left to the foreground"), and
- `add-lock not acquired ... (Unreachable(cause=UnknownHostException)) -> not retried, left to the foreground`, about 15 to 45 seconds into the background burst (the network of a background app is not yet, or no longer, reliable).

Processing also stalled while the app was killed, until the app was opened. Nothing is lost (the foreground finishes the admission), but a new device is silent for a long time in most of its groups.

What to decide: whether a background admission should refresh its group state before building (the stale base), whether an unreachable lock is retried on the next event instead of left to the foreground, and how a burst of 42 is paced. The mechanisms already tracked are [MLS joins, Welcomes and the add lock](mls-joins-welcomes-and-the-add-lock.md), [key packages and device admission](mls-key-package-pool-and-device-admission.md) and [state ownership and resume](mls-state-ownership-native-checkpoint-and-resume.md): read them first, this entry only adds the measured background figures. The raw logs of the sitting are local only (not committed).
