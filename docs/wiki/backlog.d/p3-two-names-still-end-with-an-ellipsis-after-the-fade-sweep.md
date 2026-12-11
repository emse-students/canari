## P3 - Two names still end with an ellipsis after the fade sweep: the revealed author line and the iOS native header title

target: 1.10.2

Seen on the `1.10.1-alpha.3` readings (2026-12-11, [device-verification](../device-verification.md)). The
owner's rule is that a name is never cut with an ellipsis (`.text-fade`, #4736).
Two places still end one:

- **The post's revealed author line** (`RevealedAuthorLine.svelte`, the `UserName` link under the
  association name on `/posts`) still carries `truncate`: the link's computed `text-overflow` is
  `ellipsis` on dev web and on the Mi 9T. The bench names are short, so no cut-off was SEEN, only the
  computed style. The "Ajouter un commentaire..." placeholder in the comments preview is the same class
  (not a name, so only a note).
- **The iOS native glass header title.** On the iPhone 12 (`101000103`) the conversation header pill
  reads `Bench-names-...` for the group `Bench-names-D2`: the title is drawn by the native piece, whose
  comment in `nativeGlassPiece.svelte.ts` says it is "truncated like the web's `truncate`". The web
  header title on the Mi 9T already fades (`text-fade`, computed `text-overflow: clip`), so the two
  platforms disagree on the same screen.

The reading that closes it: a long group name in the header on the iPhone fades or is shown whole, and
the computed `text-overflow` of the revealed author link is `clip` on `/posts`. The native side needs a
fade (a gradient mask on the label) or a different rule agreed with the owner, since a native label
cannot take the CSS class.
