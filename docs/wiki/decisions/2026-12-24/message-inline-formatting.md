# A message bubble draws light inline formatting (2026-12-24)

**Charter**: principle 1 (your messages are yours: the text sent is never rewritten, a marker is only read), principle 7 (simple: four markers, no toolbar, no composer change). The request comes from a user via the owner: "on pourrait appliquer le markdown en message privé ? Pas mettre toute l'interface d'écriture, mais juste *en gras* etc". The choices below are the lead's, relaying that request; each is reversible.

## The rule

The RENDERED bubble reads markers typed by hand, like WhatsApp and Messenger: `*bold*` or `**bold**`, `_italic_`, `~strike~`, `` `code` ``. Nothing else: no heading, list, link syntax, image or quote. There is no formatting toolbar and the composer is unchanged.

- **Word hugging.** An opening marker follows the start or a non-word character and precedes a non-space; a closing marker follows a non-space and precedes the end or a non-word character. `2 * 3 * 4` and `snake_case_name` stay literal. A span never crosses a newline and is never empty.
- **Nesting** falls out of the recursion (`*bold _both_*`). A code span is literal inside.
- **Links are opaque.** `splitTextWithLinks` runs first; a link is one placeholder in the scan, so a URL holding `_` or `*` is never broken, and a link inside bold stays a link (the style rides on the segment). A mention stays inside its text run and is drawn by `MessageInlineText`. A marker stuck to a URL belongs to the URL (`_https://x.fr_`), as the URL regex always took it.
- **Client side only.** The plaintext in the encrypted payload keeps its markers: no protocol change, an older client shows the asterisks.
- **No `{@html}`.** The runs are Svelte text nodes inside a span (`InlineFormatSpan`); a test proves `<script>` and `<img>` stay text.
- **One renderer.** `MessageTextBody` (every bubble: private, group, salon) and the caption of a media bubble (`MessageMediaRenderer`) both map the segments through `formatInlineSegments`.
- **Lines without markers.** The conversation list, notification rows, and reply/forward quotes call `stripInlineFormat`, the same parser, so a line never strips what the bubble would not have drawn. Native push banners (Android background, iOS, the notification extension) strip in Rust (`mobile/inline_format.rs`, applied in `extract_full_message_info` to a text, a reply and a media caption). The two strips cannot drift: both suites assert every case of `libs/contracts/inline-format-strip.cases.json`.

Code: `frontend/src/lib/utils/chat/inlineFormat.ts` (parser), `messageDisplay.ts` (`stripInlineFormat`, `splitTextWithLinksRaw`), `components/messages/InlineFormatSpan.svelte`.

## Left as it is, on purpose

- The local search snippets and index stay RAW (a search for `*gras*` finds what was typed).
- A search term spanning a style boundary (`gras` typed `*gr*as`) no longer highlights: the highlight is drawn per run.
-

## What was not built

No toolbar, shortcut keys or live preview in the composer; no triple-backtick blocks; no bracket-and-parenthesis link syntax. A reply quote cut at 100 characters mid-span shows the dangling marker as typed.
