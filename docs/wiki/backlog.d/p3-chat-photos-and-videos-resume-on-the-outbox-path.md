## P3 - a chat photo or video resumes on the outbox's own resumable path, as a reel does

target: 1.10.2

_2026-12-10: retargeted from `1.10.1`: that version holds the work in flight and the P1 entries only (owner, 2026-12-10)._

_2026-12-09: moved to 1.10.1 (was 1.10.0; 1.10.0 holds in-flight work only)._

_Opened 2026-12-06._

Left over from item 2 of
[the weak-network entry](p2-uploads-of-several-photos-are-slow-on-a-bad-network-and-stop-in-the-background.md):
chat media do not join the publish queue (the reason is on [posts](../frontend/modules/posts.md#the-other-composers-on-the-same-queue)),
so a photo or video sent in a conversation still uploads in one request, while a chat reel already
resumes part by part (RC-5: a durable session recorded before the first part, the transfer resumed
from the server's list of received parts, the take prepared outside the upload slot).

The work is INSIDE the chat outbox: widen the resumable path from a reel's take to the other media of
an entry, keep the per-conversation lanes and the MLS sealing at send time as they are, and measure
first what a chat photo and a chat video send on a weak link (the page above has the post numbers).
The gate that lifts it is a test that a photo queued in the outbox, killed mid-upload and resumed, is
delivered once and in the conversation's order.
