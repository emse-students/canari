### Fixed - the media reconciler and classification pass are safe to switch on, and the switches survive a deploy

The reference scan reads every column type, a pure ownership check no longer clears a delete reservation, a failing outbox chunk keeps its error, the pass reports unknown sizes as unmeasured instead of 0 bytes, and the four media switches are persisted by `render-env.sh`. See the [runbook](docs/wiki/runbooks/media-reclaim-switch-on.md).
