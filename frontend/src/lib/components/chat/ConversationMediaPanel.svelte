<script lang="ts">
  import { intlLocale } from '$lib/utils/intlLocale';
  import SegmentedControl from '$lib/components/ui/SegmentedControl.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    Image as ImageIcon,
    Link as LinkIcon,
    FileText,
    Download,
    Maximize2,
    ExternalLink,
  } from '@lucide/svelte';
  import { MediaService } from '$lib/media';
  import { logMediaFailure, mediaFailureCause } from '$lib/utils/mediaErrors';
  import { mediaFailureLabel } from '$lib/utils/mediaFailureLabel';
  import { showToast } from '$lib/stores/toast.svelte';
  import { openExternal } from '$lib/utils/openExternal';
  import { getUserDisplayNameSync } from '$lib/utils/users/displayName';
  import ConversationMediaViewer from './ConversationMediaViewer.svelte';
  import { viewerItemKey } from '$lib/utils/chat/viewerSequence';
  import SharedMediaThumb from './SharedMediaThumb.svelte';
  import type { SharedContent } from '$lib/utils/chat/sharedContent';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { m } from '$lib/paraglide/messages';
  import { formatFileSize } from '$lib/utils/fileSize';

  interface Props {
    /** Conversation whose shared content is displayed (groupId or channel_<id>). */
    conversationId: string;
    /** Loads the full aggregated shared content from the local message history. */
    loadSharedContent: (conversationId: string) => Promise<SharedContent>;
    /** The conversation's nickname scope ("Modifier les pseudos"): a sender is named in it. */
    nicknameScope?: string | null;
    /**
     * Takes the reader to the message that carried an item: the tab's PRIMARY tap. The host closes
     * the panel and runs the thread's own jump, which pages older history in when the message is
     * far back. Opening the file or link itself stays one tap away, as a secondary control.
     */
    onOpenMessage: (messageId: string) => void;
  }

  let { conversationId, loadSharedContent, nicknameScope = null, onOpenMessage }: Props = $props();

  /** The primary tap of every item: logged here, the jump itself is the host's. */
  function showMessage(messageId: string, kind: Tab) {
    console.log(`[MEDIA_PANEL] ${kind} item tapped: showing message ${messageId.slice(0, 8)}...`);
    onOpenMessage(messageId);
  }

  type Tab = 'media' | 'links' | 'files';
  let activeTab = $state<Tab>('media');
  let loading = $state(false);
  let content = $state<SharedContent>({ media: [], files: [], links: [] });
  /** Number of media thumbnails currently mounted (bounds concurrent decryptions). */
  let mediaWindow = $state(60);

  /** Index into content.media of the open lightbox, or null when closed. */
  let lightboxIndex = $state<number | null>(null);

  const dateFmt = $derived(
    new Intl.DateTimeFormat(intlLocale(), {
      day: '2-digit',
      month: 'short',
      year: '2-digit',
    })
  );

  function senderName(userId: string): string {
    return getUserDisplayNameSync(userId, undefined, nicknameScope ?? undefined);
  }

  function hostOf(url: string): string {
    try {
      return new URL(url).host.replace(/^www\./, '');
    } catch {
      return url;
    }
  }

  /*
   * (Re)load whenever the conversation changes.
   *
   * The `open` guard that used to be here is gone WITH the prop: the panel is now mounted only
   * while it is showing, so "open" is no longer a state this component can be in and false for -
   * it is the difference between existing and not.
   */
  $effect(() => {
    if (!conversationId) return;
    const id = conversationId;
    loading = true;
    mediaWindow = 60;
    activeTab = 'media';
    loadSharedContent(id)
      .then((c) => {
        if (conversationId === id) content = c;
      })
      .catch(() => {
        if (conversationId === id) content = { media: [], files: [], links: [] };
      })
      .finally(() => {
        if (conversationId === id) loading = false;
      });
  });

  async function downloadFile(ref: (typeof content.files)[number]['media']) {
    try {
      const url = await new MediaService().downloadAndDecrypt(ref);
      await downloadDecryptedFile(url, ref.fileName ?? 'fichier');
    } catch (err) {
      // A console line is a trace for us, not an answer for the user: pressing a download
      // button and getting nothing at all is the same silent gap as a missing image.
      const cause = mediaFailureCause(err);
      logMediaFailure('ConversationMediaPanel.download', cause, ref.mediaId, err);
      showToast(
        mediaFailureLabel(cause, {
          expired: m.msg_media_expired_label(),
          other: m.msg_image_load_error(),
        })
      );
    }
  }

  function openLink(url: string) {
    void openExternal(url);
  }

  const tabs = $derived([
    {
      key: 'media' as const,
      label: m.chat_media_tab(),
      icon: ImageIcon,
      badge: content.media.length,
    },
    {
      key: 'links' as const,
      label: m.chat_links_tab(),
      icon: LinkIcon,
      badge: content.links.length,
    },
    {
      key: 'files' as const,
      label: m.chat_files_tab(),
      icon: FileText,
      badge: content.files.length,
    },
  ]);
</script>

<!--
  CONTENT ONLY, and the scrim it used to draw is the reason this file changed. It portalled itself
  to `fixed inset-0` with a black overlay on EVERY viewport, so on a desktop with room for a third
  column it covered the conversation it was describing. `ConversationSidePanel` owns the shell, the
  header and the close button now; the search action is handed up to it as a header control.
-->
<div class="flex h-full min-h-0 flex-col">
  <!-- Tabs -->
  <div class="border-cn-border border-b px-(--side-panel-inset) py-2">
    <SegmentedControl
      items={tabs}
      value={activeTab}
      onSelect={(key) => (activeTab = key)}
      label={m.chat_media_tab()}
      tone="yellow"
    />
  </div>

  <!-- Content -->
  <div class="min-h-0 flex-1 overflow-y-auto px-(--side-panel-inset) py-3">
    {#if loading}
      <div class="flex justify-center py-16">
        <div
          class="border-accent-icon h-7 w-7 animate-spin rounded-full border-4 border-t-transparent"
        ></div>
      </div>
    {:else if activeTab === 'media'}
      {#if content.media.length === 0}
        <p class="text-text-muted py-12 text-center text-sm">{m.chat_no_shared_media()}</p>
      {:else}
        <div class="grid grid-cols-3 gap-1.5">
          {#each content.media.slice(0, mediaWindow) as item (item.messageId + item.media.mediaId)}
            <div class="relative">
              <SharedMediaThumb
                media={item.media}
                label={m.chat_show_message_label()}
                onClick={() => showMessage(item.messageId, 'media')}
              />
              <Button
                variant="bare"
                data-open-media
                onclick={() => (lightboxIndex = content.media.indexOf(item))}
                class="absolute top-1 right-1 flex h-7 w-7 items-center justify-center rounded-full bg-black/55 text-white before:absolute before:-inset-2 before:content-['']"
                aria-label={m.chat_open_media_label()}
              >
                <Maximize2 size={14} />
              </Button>
            </div>
          {/each}
        </div>
        {#if content.media.length > mediaWindow}
          <button
            type="button"
            onclick={() => (mediaWindow += 60)}
            class="border-cn-border text-text-muted mt-3 w-full rounded-xl border py-2 text-sm font-semibold hover:bg-black/5 dark:hover:bg-white/10"
          >
            {m.chat_see_more_media_button({ content: content.media.length - mediaWindow })}
          </button>
        {/if}
      {/if}
    {:else if activeTab === 'links'}
      {#if content.links.length === 0}
        <p class="text-text-muted py-12 text-center text-sm">{m.chat_no_shared_links()}</p>
      {:else}
        <div class="flex flex-col gap-1">
          {#each content.links as link (link.messageId + link.url)}
            <div
              class="flex items-center gap-1 rounded-xl transition-colors hover:bg-black/5 dark:hover:bg-white/10"
            >
              <Button
                variant="bare"
                data-show-message
                onclick={() => showMessage(link.messageId, 'links')}
                aria-label={m.chat_show_message_label()}
                class="flex min-w-0 flex-1 flex-col items-start gap-0.5 px-3 py-2 text-left"
              >
                <span class="text-accent-text text-fade w-full text-sm font-semibold"
                  >{hostOf(link.url)}</span
                >
                <span class="text-text-muted text-fade w-full text-xs">{link.url}</span>
                <span class="text-text-muted/80 text-2xs"
                  >{senderName(link.senderId)} · {dateFmt.format(link.timestamp)}</span
                >
              </Button>
              <Button
                variant="bare"
                data-open-link
                onclick={() => openLink(link.url)}
                aria-label={m.chat_open_link_label()}
                class="text-text-muted shrink-0 p-3"
              >
                <ExternalLink size={16} />
              </Button>
            </div>
          {/each}
        </div>
      {/if}
    {:else if content.files.length === 0}
      <p class="text-text-muted py-12 text-center text-sm">{m.chat_no_shared_files()}</p>
    {:else}
      <div class="flex flex-col gap-1">
        {#each content.files as file (file.messageId + file.media.mediaId)}
          <div
            class="flex items-center gap-1 rounded-xl transition-colors hover:bg-black/5 dark:hover:bg-white/10"
          >
            <Button
              variant="bare"
              data-show-message
              onclick={() => showMessage(file.messageId, 'files')}
              aria-label={m.chat_show_message_label()}
              class="flex min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left"
            >
              <span
                class="bg-accent/15 text-cn-ink flex h-9 w-9 shrink-0 items-center justify-center rounded-lg"
              >
                <FileText size={18} />
              </span>
              <span class="min-w-0 flex-1">
                <span class="text-text-main text-fade block text-sm font-medium"
                  >{file.media.fileName ?? m.chat_file_label()}</span
                >
                <span class="text-text-muted block text-xs"
                  >{formatFileSize(file.media.size)} · {senderName(file.senderId)} · {dateFmt.format(
                    file.timestamp
                  )}</span
                >
              </span>
            </Button>
            <Button
              variant="bare"
              data-download-file
              onclick={() => downloadFile(file.media)}
              aria-label={m.msg_download_file_label()}
              class="text-text-muted shrink-0 p-3"
            >
              <Download size={16} />
            </Button>
          </div>
        {/each}
      </div>
    {/if}
  </div>
</div>

{#if lightboxIndex !== null && content.media[lightboxIndex]}
  <ConversationMediaViewer
    items={content.media}
    startKey={viewerItemKey(content.media[lightboxIndex])}
    onClose={() => (lightboxIndex = null)}
  />
{/if}
