### Fixed - a catch-up no longer rings or notifies message by message

Reconnecting after a long absence drained the backlog and played the trill or raised a notification for old messages. A message whose frame did not arrive live (`catchUp`, decided where the delivery route is known) is stored and counted unread but is silent; the drain ends with at most one trill, and only where you can see the arrival ([sounds](docs/wiki/frontend/sounds.md#a-catch-up-is-quiet-per-message-owner-2026-12-07)).
