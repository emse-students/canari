## P2 - a salon message arrives before its seed, is refused as unreadable, and heals only on the refetch (owner web log `1.8.3`, 2026-11-28 12:00:49)

target: 1.8.5

Owner's web log `1.8.3`, 2026-11-28. At 12:00:48.856 a payload frame for key group `f56401b2` is
being processed (it carries the salon's seed). At 12:00:49.318 the salon message
(`channel.message.created`, channel `c8e6c847`) arrives on the socket and is read at once:
`[CHANNEL] Message 445a1b73 of c8e6c847 is unreadable and is not rendered - no seed for session ...
(repairable)`, then `[UNREAD] ... could not be opened here - silent, no badge owed`. The key-group
frame finishes at 12:00:49.351, the channel's messages are refetched at 12:00:49.534, and Graine says
the missing seed `arrived with this device's own backlog` (12:00:49.966). The message is drawn after
the refetch.

**A race that heals is still a defect** (CLAUDE.md). The two paths overlap because the salon frame
is read on arrival while the MLS queue still holds the frame that carries its seed, and that fact is
available: the inbound queue knows a frame of the community's key group is in flight. **Owed:** a
salon message whose seed is absent waits for the key group's queue to drain (an event, not a timer)
before it is declared unreadable, and the badge decision follows the read instead of preceding it.
See [channel-encryption](../protocols/channel-encryption.md).
