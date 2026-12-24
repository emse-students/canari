<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import EmojiText from '$lib/components/shared/EmojiText.svelte';
  /**
   * A QUOTED MESSAGE IS A SECOND BUBBLE STACKED FLUSH ABOVE THE REPLY, NOT A STRIP INSIDE IT.
   *
   * It was a strip inside until 2026-09-22 - a left-barred `bg-black/5` block with the author's
   * name in bold, sharing the reply's background and its padding box. The user asked for the
   * reference's treatment (*"Pour l'UI des reponses dans les conversations, Messenger fait un truc
   * joli. Tu peux regarder et imiter ?"*), and it is a different construction, not a restyling.
   *
   * MEASURED on Messenger 579.0.0.61.91, Mi 9T, 1080px wide at x2.75 density, on the SAME thread in
   * both themes so the two readings differ only by the theme:
   *
   * | | dark | light |
   * | --- | --- | --- |
   * | thread ground | #000000 | #ffffff |
   * | reply bubble | rgb(51,51,52) | rgb(242,244,247) |
   * | quote bubble | rgb(31,31,31) | rgb(247,248,250) |
   * | quote fill as a fraction of the bubble, over the ground | 31/51 = 0.61 | 8/13 = 0.62 |
   * | quote text | rgb(176,179,184) | rgb(101,104,108) |
   * | reply text | rgb(255,255,255) | rgb(0,0,0) |
   *
   * TWO THINGS FALL OUT OF THAT TABLE AND THEY ARE WHY THIS IS CHEAP TO BUILD HERE.
   *
   * **The quote fill is an OPACITY, not a colour.** The same ~62% of the bubble over the thread
   * ground explains both themes, although one recedes toward black and the other toward white. So
   * it needs no token and no hex: `bg-bubble-in/65` and `bg-bubble-out/65`. The 65 rather than the
   * measured 60-62 is the one deliberate departure, and it is forced by this app's own palette:
   * Canari's outgoing bubble is `--accent` carrying DARK text, where the reference's is blue
   * carrying white. Receding a saturated yellow toward black drags it toward the ink on top of it,
   * and at 60% the dark-theme outgoing pair measures 4.45:1 - a hair under AA for body text, which
   * this is. 65% is inside the measurement's own spread (0.61 and 0.62 were the two readings) and
   * puts the worst of the four cases at 5.2:1. The other three are 4.6 or better.
   *
   * **The quote text is already in this repository.** The reference's two values are rgb(176,179,184)
   * and rgb(101,104,108); `--text-muted` here was `#b0b3b8` and `#65686c` (light is now `#63666a`, one step darker for AA on the input fill, `darkContrast.test.ts`), the same pair
   * exactly - both were measured from the same reference, years apart, and landed on the same
   * numbers. So an incoming quote is `text-text-muted` at full strength, not a dimmed body colour.
   *
   * THE NAME MOVED OUT OF THE QUOTE AND INTO A CAPTION ROW. The reference does not repeat the
   * author inside the quote; it writes one small muted line above the pair saying who answered
   * whom - "Leon t'a repondu" - with a reply-arrow glyph, and that line is inset to the BUBBLE'S
   * TEXT left edge rather than to the bubble's own edge (measured: arrow at x=165, quote text at
   * x=160, quote bubble at x=129). The wording lives in `replyCaption`: when the sender header is already
   * drawn above (a group's first bubble) the caption drops the replier and names the quoted author
   * ("A repondu a Bob" / "A repondu a son message"); otherwise it stays self-contained.
   *
   * THE QUOTED AUTHOR'S PROFILE LINK IS GONE, deliberately. It was an `<a>` nested inside the
   * quote's `<Button variant="bare">` - invalid markup, and the reference has no such link either: the whole quote
   * is one target that jumps to the original message, whose own avatar opens the profile. The
   * affordance survives one hop away and the component no longer needs the author's id at all.
   */
  import { CornerUpLeft } from '@lucide/svelte';
  import {
    shortenReplyPreview,
    getBubbleShapeClass,
    gifPreviewUrl,
    isPictureQuote,
  } from '$lib/utils/chat/messageDisplay';
  import { m } from '$lib/paraglide/messages';
  import { replyCaption } from '$lib/utils/chat/replyCaption';
  import ReplyGifThumb from './ReplyGifThumb.svelte';
  import ReplyMediaThumb from './ReplyMediaThumb.svelte';
  import type { QuotedVisual } from '$lib/utils/chat/quotedMedia';
  import {
    onDecryptedMediaHeld,
    releaseDecryptedMediaBlobUrl,
    retainWarmDecryptedMediaBlobUrl,
  } from '$lib/utils/mediaBlobCache';
  import { placeholderDataUrl } from '$lib/utils/mediaPlaceholder';
  import { mediaKindLabel } from '$lib/envelope';

  interface Props {
    /** ID of the quoted message, used for scroll-to navigation. */
    replyId?: string;
    /** Raw content of the quoted message (will be shortened automatically). */
    content: string;
    /** True when the REPLY (not the quote) is the reader's own message. Decides side and palette. */
    isOwn: boolean;
    /** Pre-resolved given name of the author of the reply, named only when it is not the reader. */
    replierDisplayName: string;
    /** Author id of the reply. */
    replierId?: string;
    /** Author id of the quoted message. */
    quotedId?: string;
    /** Pre-resolved given name of the quoted message's author. */
    quotedDisplayName?: string;
    /** The reader's id, so a quote of the reader's own message reads "you". */
    currentUserId?: string;
    /** True when the sender's name is already drawn above the bubble (see `replyCaption`). */
    headerShown?: boolean;
    /**
     * The quoted photo or video, when the thread holds the original (`quotedVisualMedia`). The quote
     * then draws a small dimmed thumbnail from what this device already has, never a fetch.
     */
    quotedMedia?: QuotedVisual | null;
    /**
     * True when the quoted message is deleted NOW (`isQuoteParentDeleted`). The stored snapshot is
     * then never drawn: a neutral placeholder takes its place (charter, principle 1).
     */
    parentDeleted?: boolean;
    /** Called when the user clicks the quote to navigate to the original message. */
    onNavigateToMessage?: (id: string) => void;
  }

  let {
    replyId,
    content,
    isOwn,
    replierDisplayName,
    replierId = '',
    quotedId = '',
    quotedDisplayName = '',
    currentUserId = '',
    headerShown = false,
    quotedMedia = null,
    parentDeleted = false,
    onNavigateToMessage,
  }: Props = $props();

  const previewText = $derived(shortenReplyPreview(content));
  /** Set when the quoted message is a GIF: the quote then draws the picture, never its address. */
  const gifUrl = $derived(gifPreviewUrl(content));

  /** The decrypted blob already in memory for the quoted media, held while this quote is mounted. */
  let heldBlobUrl = $state<string | null>(null);
  const hashUrl = $derived(placeholderDataUrl(quotedMedia?.ref.placeholder));
  /** What the thumbnail draws; none means the text label stays, a legitimate state (debug only). */
  const thumbSrc = $derived(heldBlobUrl ?? hashUrl);
  const mediaLabel = $derived(quotedMedia ? mediaKindLabel(quotedMedia.ref) : '');
  const mediaCaption = $derived(quotedMedia ? shortenReplyPreview(quotedMedia.caption) : '');
  /**
   * A quoted picture (GIF, photo, video) is drawn as the picture alone, the way Messenger does: no
   * bubble fill and no padding around it. Wrapped in the own-bubble colour it read as a second
   * bubble of mine (owner, 2026-12-22), so only a TEXT quote keeps the bubble.
   */
  const pictureQuote = $derived(!parentDeleted && isPictureQuote(content, !!quotedMedia));

  // Takes the held blob when there is one, else waits for the store to say it landed - the
  // original's own bubble may still be downloading. Keyed on the quoted ref, so a ref that changes
  // or an original that joins the thread late is followed; the cleanup releases the hold (only if
  // one was taken) and cancels the wait. A VIDEO takes no hold: it would pin the blob for a quote,
  // so it draws its ThumbHash, or its label.
  $effect(() => {
    const ref = quotedMedia?.ref;
    if (!ref || ref.type !== 'image') return;
    let held = false;
    let cancelWait: (() => void) | null = null;
    const take = () => {
      const warm = retainWarmDecryptedMediaBlobUrl(ref);
      if (!warm) return;
      held = true;
      heldBlobUrl = warm;
    };
    take();
    if (!held) {
      cancelWait = onDecryptedMediaHeld(ref, () => {
        cancelWait = null;
        take();
      });
    }
    return () => {
      cancelWait?.();
      if (held) releaseDecryptedMediaBlobUrl(ref);
      heldBlobUrl = null;
    };
  });

  /** Who answered whom, in one line; drops the replier when the header above already names them. */
  const caption = $derived(
    replyCaption({
      headerShown,
      isOwn,
      replierId,
      quotedId,
      currentUserId,
      replierName: replierDisplayName,
      quotedName: quotedDisplayName,
    })
  );
</script>

<!--
  `items-end`/`items-start` rather than `text-right`: the quote is content-sized, so the side it
  hugs is a flex decision, and the caption must hug the same one.
-->
<div class="flex w-full flex-col {isOwn ? 'items-end' : 'items-start'}">
  <!--
    `px-3` matches the bubble's own horizontal padding, which is what puts the arrow on the quoted
    text's left edge rather than on the bubble's - the measured inset in the reference. `mb-1` is
    the 23px the reference leaves between the caption's descenders and the quote's top edge.
  -->
  <div class="text-text-muted mb-1 flex max-w-full items-center gap-1 px-3 text-xs">
    <CornerUpLeft size={13} class="shrink-0" aria-hidden="true" />
    <span class="text-fade"><EmojiText text={caption} /></span>
  </div>

  <!--
    A TEXT QUOTE HAS NO MARGIN UNDER IT. The reference shares a pixel row between the quote's bottom
    edge and the reply's top edge, and the two square corners at that seam only read as one stacked
    shape while nothing separates them - see `stackedQuotePosition`, which puts the reply's matching
    tail on the facing corner. A PICTURE QUOTE is not a bubble: it keeps `mb-1` and the reply
    keeps its normal corner (`isPictureQuote` is the one predicate both sides read).
  -->
  <Button
    variant="bare"
    data-testid="reply-quote"
    data-quote-kind={pictureQuote ? 'picture' : 'text'}
    class="max-w-full cursor-pointer text-left text-sm transition-opacity {pictureQuote
      ? 'hover:opacity-100'
      : 'hover:opacity-80'} {pictureQuote
      ? 'text-text-muted mb-1'
      : `${getBubbleShapeClass('start', isOwn)} px-3 py-2 ${
          isOwn ? 'bg-bubble-out/65 text-bubble-out-text' : 'bg-bubble-in/65 text-text-muted'
        }`}"
    onclick={(e) => {
      e.stopPropagation();
      if (replyId) onNavigateToMessage?.(replyId);
    }}
    title={m.msg_go_to_quoted_message_label()}
    aria-label={m.msg_go_to_quoted_message_label()}
  >
    {#if parentDeleted}
      <span class="text-fade block italic" data-testid="reply-quote-deleted">
        {m.msg_quote_deleted()}
      </span>
    {:else if gifUrl}
      <ReplyGifThumb url={gifUrl} />
    {:else if quotedMedia && thumbSrc}
      <span class="flex items-center gap-2">
        <ReplyMediaThumb
          src={thumbSrc}
          label={mediaLabel}
          width={quotedMedia.ref.width}
          height={quotedMedia.ref.height}
        />
        {#if mediaCaption}
          <span class="text-fade min-w-0"><EmojiText text={mediaCaption} /></span>
        {/if}
      </span>
    {:else}
      <span class="text-fade block"><EmojiText text={previewText} /></span>
    {/if}
  </Button>
</div>
