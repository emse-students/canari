## P2 - a salon message arrives before its seed, is refused as unreadable, and heals only on the refetch (owner web log `1.8.3`, 2026-11-28)

target: 1.9.1

_2026-12-05: moved to 1.9.1 when 1.9.0 was cut to a weekly size (owner, 2026-12-05)._

Owner's web log `1.8.3`, 2026-11-28. At 12:00:48.856 a payload frame for key group `f56401b2` is
being processed (it carries the salon's seed). At 12:00:49.318 the salon message
(`channel.message.created`, channel `c8e6c847`) arrives on the socket and is read at once:
`[CHANNEL] Message 445a1b73 of c8e6c847 is unreadable and is not rendered - no seed for session ...
(repairable)`, then `[UNREAD] ... could not be opened here - silent, no badge owed`. The key-group
frame finishes at 12:00:49.351, the channel's messages are refetched at 12:00:49.534, and Graine says
the missing seed `arrived with this device's own backlog` (12:00:49.966). The message is drawn after
the refetch.

**Cause, found 2026-12-03.** The page path already waited for the key group's drain
(`salonKeysNow`), the live path did not: `handleChannelEvent` opened the frame at once
(`channelEventHandler.ts`, the `openChannelMessageProving` call) and decided unreadable, repair and
badge in its `catch`. Reproduced on dev with the web seats (W2's CPU throttled): key-group frame
`Processing` at 46.445, message refused at 46.491, seed stored at 46.505.

**Fixed in code** (`fix/salon-message-before-seed`): the live open goes through
`openSalonFrameAfterItsKeys`, which opens a frame whose seed is missing again after the key group's
drain before any verdict - an event, never a timer; the badge decision follows the read. Mechanism in
[channel-encryption](../protocols/channel-encryption.md#45-a-missing-seed-is-requested-and-said-out-loud).
What still closes it is the reading in
[its reading entry](a-salon-message-is-drawn-before-its-key-arrives-reading.md); this file is deleted
with it.
