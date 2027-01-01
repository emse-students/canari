<script lang="ts">
  import { isGifUrl, splitWithHighlight } from '$lib/utils/chat/messageDisplay';
  import GifEmbed from './GifEmbed.svelte';
  import AppLink from '../shared/AppLink.svelte';
  import LinkPreviewCard from './LinkPreviewCard.svelte';
  import type { LinkPreviewRef } from '$lib/linkPreview/linkPreviewRef';
  import SharedPostCard from './SharedPostCard.svelte';
  import { parseCanariLinkTarget } from '$lib/utils/canariLinkPreviewFormat';
  import MessageInlineText from './MessageInlineText.svelte';
  import EmojiText from '../shared/EmojiText.svelte';
  import InlineFormatSpan from './InlineFormatSpan.svelte';
  import { formatInlineSegments } from '$lib/utils/chat/inlineFormat';

  import type { TextLinkSegment as TextSegment } from '$lib/utils/chat/messageDisplay';

  interface Props {
    /** Pre-split text+link segments produced by splitTextWithLinks. */
    textSegments: TextSegment[];
    /** Active search term for in-text highlighting (empty string = no highlight). */
    searchTerm: string;
    /** When true, renders text in italic with reduced opacity. */
    isDeleted: boolean;
    /** First HTTP URL in the text, used to show a link preview card below the message. */
    firstLink: string | null;
    /**
     * The preview the SENDER sealed into the message for `firstLink`. When set the card fetches nothing:
     * no server learns who read the link. Absent on an old message, whose card still asks for it.
     */
    sealedPreview?: LinkPreviewRef;
    /** Jumbomoji: an emoji-only message (see MessageBubble's `isEmojiOnly`) renders larger. */
    jumbo?: boolean;
    /** True inside the sender's own (accent-filled) bubble: a mention then takes the bubble's colour. */
    onOwnBubble?: boolean;
    /** See `MessageInlineText`'s `everyoneHonoured`. */
    everyoneHonoured?: boolean;
  }

  let {
    textSegments,
    searchTerm,
    isDeleted,
    firstLink,
    sealedPreview,
    jumbo = false,
    onOwnBubble = false,
    everyoneHonoured = true,
  }: Props = $props();

  // NOT folded here: `splitWithHighlight` folds both sides itself, because it also needs the
  // map back to the original text and a pre-folded needle would hide that from its signature.
  const normalizedSearchTerm = $derived(searchTerm.trim());

  /** The runs of the message with their `*bold*` / `_italic_` / `~strike~` / `code` style. */
  const runs = $derived(formatInlineSegments(textSegments));

  /** True if the message contains only a link (no surrounding text) - the raw URL is hidden.
   * Excludes GIFs, which render inline inside the <p>. */
  const isLinkOnly = $derived(
    firstLink !== null &&
      !isGifUrl(firstLink) &&
      textSegments.every((s) => s.type === 'link' || (s.type === 'text' && s.value.trim() === ''))
  );
</script>

{#if !isLinkOnly}
  <p
    class="{jumbo
      ? 'text-3xl leading-tight'
      : 'text-sm leading-relaxed'} wrap-anywhere whitespace-pre-wrap select-text pointer-coarse:select-none pointer-coarse:[-webkit-touch-callout:none] {isDeleted
      ? 'italic opacity-60'
      : ''}"
  >
    {#each runs as segment, index (`${segment.type}-${segment.value}-${index}`)}
      <InlineFormatSpan style={segment.style}>
        {#if segment.type === 'link'}
          {#if !segment.noEmbed && isGifUrl(segment.value)}
            <GifEmbed url={segment.value} />
          {:else}
            <AppLink href={segment.value} />
          {/if}
        {:else}
          {#each
            splitWithHighlight(
              segment.value,
              normalizedSearchTerm
            ) as part, pIndex (`${pIndex}-${part.text}`)
          }
            {#if part.hit}
              <mark class="bg-accent/20 rounded px-0.5 text-inherit">
                <EmojiText text={part.text} />
              </mark>
            {:else}
              <MessageInlineText text={part.text} {onOwnBubble} {everyoneHonoured} />
            {/if}
          {/each}
        {/if}
      </InlineFormatSpan>
    {/each}
  </p>
{/if}
{#if firstLink && !isGifUrl(firstLink)}
  <!-- CAPPED IN A CONVERSATION, NOT IN THE FEED (user, 2026-09-25). The bubble is `w-fit` and holds
       no width of its own, so a card with a long title stretched across the whole thread - a single
       line of title over a band of blurred poster. `max-w-sm` is a link card's width in Messenger's
       order of magnitude; the feed's `PostContent` mounts the card without this wrapper and keeps the
       post's own column. -->
  <div class="w-full max-w-sm">
    <!-- A link to a post or a CanaReel draws the Instagram-style share card; the message bytes are
         the same link, so an older app keeps its generic card. -->
    {#if parseCanariLinkTarget(firstLink)?.kind === 'post'}
      <SharedPostCard url={firstLink} standalone={isLinkOnly} />
    {:else}
      <LinkPreviewCard url={firstLink} standalone={isLinkOnly} sealed={sealedPreview} />
    {/if}
  </div>
{/if}
