## P3 - Two names still end with an ellipsis after the fade sweep: the iOS native header title

target: 1.10.2

Seen on the `1.10.1-alpha.3` readings (2026-12-11, [device-verification](../device-verification.md)). The
owner's rule is that a name is never cut with an ellipsis (`.text-fade`, #4736).
One place still ends one (the revealed author line was the other, now closed):

- _The post's revealed author line is closed: it fades (`text-fade`) at the head of the 1.10.2 branch; its computed `text-overflow` is `clip`._
- **The iOS native glass header title.** On the iPhone 12 (`101000103`) the conversation header pill
  reads `Bench-names-...` for the group `Bench-names-D2`: the title is drawn by the native piece, whose
  comment in `nativeGlassPiece.svelte.ts` says it is "truncated like the web's `truncate`". The web
  header title on the Mi 9T already fades (`text-fade`, computed `text-overflow: clip`), so the two
  platforms disagree on the same screen.

The reading that closes it: a long group name in the header on the iPhone fades or is shown whole. The native side needs a
fade (a gradient mask on the label) or a different rule agreed with the owner, since a native label
cannot take the CSS class.
