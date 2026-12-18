### Changed - lives: a viewer count that no longer walks every seat, a poll pace the server tells, a replay card that counts the whole media

A live's viewer count is read from its own seat set instead of a walk of every seat of the host, the manifest tells
the poll interval (1 s up to 100 viewers, slower above; older apps keep 1 s), and a replay card's length counts the
segments' media, so a burst at the start no longer shortens it by about 6 s
([lives](docs/wiki/services/lives.md#the-viewer-count-2026-10-21), [live-replays](docs/wiki/live-replays.md#the-cards-length-2026-12-17)).
