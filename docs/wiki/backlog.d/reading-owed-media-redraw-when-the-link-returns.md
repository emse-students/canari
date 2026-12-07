## Reading owed - media that failed offline redraw by themselves when the link returns

target: 1.9.0

Built in #4548 ([sessions](../sessions.md)): the `authToken` prop chain is gone, and media that
failed `unreachable` redraw through one shared retry (`retryMediaOnReconnect`). The helper is unit
tested; no test drives a real component through offline, failure and reconnect. On the first alpha
carrying it, on the Mi 9T: (1) airplane mode, cold launch, unlock; open the feed, a conversation
with pictures and its shared-media panel, a reel and a comment thread with a picture. (2) Turn the
network back on and touch nothing: every picture that failed draws within a few seconds. (3) The
log shows one "media waiting for the link" line and one "link back" line for the episode, not one
per card.
