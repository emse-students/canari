<script lang="ts">
  import Button from '$lib/components/ui/Button.svelte';
  import { resolve } from '$app/paths';
  import { onMount } from 'svelte';
  import { Log } from '$lib/utils/Log';
  import { page } from '$app/state';
  import { goto } from '$app/navigation';
  import { dropAddressFragment } from '$lib/utils/historyOverlayStack';
  import { channelService } from '$lib/services/ChannelService';
  import { describeCommunityRefusal } from '$lib/utils/chat/communityErrors';
  import { refusalCode } from '$lib/utils/apiRefusal';
  import { openInvitedChannel } from '$lib/utils/chat/notificationRouting';
  import { currentUserId } from '$lib/stores/user';
  import { publicMediaSrc } from '$lib/utils/apiUrl';
  import { Users, LoaderCircle, CircleAlert } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import PageContainer from '$lib/components/layout/PageContainer.svelte';
  import { takeInviteFragment, keepInviteFragment } from '$lib/utils/chat/inviteFragment';
  import { voucherFromInviteFragment } from '$lib/utils/graine/admissionIssue';
  import { readCommunityInviteFragment } from '$lib/utils/chat/communityInviteName';

  const token = $derived((page.params as Record<string, string>).token);

  let loading = $state(true);
  let joining = $state(false);
  let error = $state('');
  let preview = $state<{
    valid: boolean;
    workspaceName: string | null;
    workspaceSlug: string | null;
    imageMediaId: string | null;
  } | null>(null);

  /**
   * The link's fragment - the proof that lets a member hand this newcomer the community's past
   * (channel-encryption section 25). Read once, here: a sign-in in between would lose it, so it is
   * kept in this tab's session storage across that redirect and never sent anywhere.
   */
  let inviteFragment = '';

  /**
   * The community's name as the SHARER'S device wrote it in the link (sealed names, slice E2b), or
   * null for a link that names nothing. The server's preview wins while it names the community; the
   * fragment names the card only when it does not.
   */
  let fragmentName = $state<string | null>(null);
  const shownName = $derived(preview?.workspaceName?.trim() || fragmentName || '');

  onMount(async () => {
    inviteFragment = takeInviteFragment(token, window.location.hash);
    fragmentName = readCommunityInviteFragment(inviteFragment).name;
    // The fragment is a secret: cleared from the address at once, so a copied or bookmarked
    // address does not carry it along.
    dropAddressFragment();
    // Not authenticated yet: send to login, returning here afterwards (token is in the path).
    if (!currentUserId()) {
      keepInviteFragment(token, inviteFragment);
      await goto(resolve(`login?returnTo=${encodeURIComponent(`/c/join/${token}`)}`), {
        replace: true,
      });
      return;
    }
    try {
      preview = await channelService.getInvitePreview(token);
    } catch (e) {
      Log.d('community invite preview failed', e);
      error = m.invite_not_found();
    } finally {
      loading = false;
    }
  });

  async function join() {
    joining = true;
    error = '';
    try {
      const { workspaceId } = await channelService.acceptInvite(token, await admissionVoucher());
      // Land IN the community that was just joined, not on a bare /communities where the sidebar
      // falls back to whichever community sorts first. Resolving the slug gives its first channel,
      // which is the deep-link target the notification machinery already knows how to open.
      const firstChannelId = await firstChannelOf(workspaceId);
      if (firstChannelId) {
        await openInvitedChannel(firstChannelId);
        return;
      }
      await goto(resolve('/communities'), { replace: true });
    } catch (e) {
      // A link outliving its community is refused with a code rather than a sentence, so the
      // reason survives any rewording on the server side.
      const coded = describeCommunityRefusal(refusalCode(e));
      Log.d('community invite accept failed', e);
      error = coded ?? m.community_join_error_fallback();
      joining = false;
    }
  }

  /**
   * The voucher built from the link's fragment, or `undefined` for a link that carried none. A
   * fragment that cannot be redeemed is said at error and the join goes on: it still admits, it
   * gives no past, and the user can follow a newer link to get one.
   */
  async function admissionVoucher(): Promise<string | undefined> {
    const { grant } = readCommunityInviteFragment(inviteFragment);
    if (!grant) {
      console.info('[INVITE] this link carries no admission proof - joining with no past');
      return undefined;
    }
    try {
      return await voucherFromInviteFragment(grant, currentUserId() ?? '');
    } catch (e) {
      console.error(
        `[INVITE] the link's admission proof could not be redeemed - joining with no past: ${String(e)}`
      );
      return undefined;
    }
  }

  /**
   * Landing channel of a workspace, or null when the lookup fails - a community with no channel
   * the caller may read is possible, and a failed resolution must not block a successful join.
   *
   * A public channel is preferred: the endpoint only returns channels the caller may read, but a
   * fresh joiner belongs in the community's open room rather than in whichever private channel
   * happens to sort first.
   */
  async function firstChannelOf(workspaceId: string | undefined): Promise<string | null> {
    if (!workspaceId) {
      Log.w('JOIN', 'ERROR the accept answer carries no community id: no landing channel resolved');
      return null;
    }
    try {
      const detail = await channelService.getWorkspaceDetailById(workspaceId);
      const channels = detail?.channels ?? [];
      const target = channels.find((ch) => ch.visibility !== 'private') ?? channels[0];
      const channelId = target?.id ?? target?._id;
      return channelId ? String(channelId).replace(/^channel_/, '') : null;
    } catch {
      return null;
    }
  }
</script>

<!--
  The URL carries the invite, so the page sends only its origin as Referer (strict-origin: no-referrer
  would outlive the page and make every same-origin POST carry `Origin: null`). The policy is a HEADER
  of this page (`$capability_referrer_policy`, Dockerfile.frontend); this <meta> restates it where no
  nginx answers - the Tauri app, a dev server - and for a client-side navigation here.
-->
<svelte:head>
  <meta name="referrer" content="strict-origin" />
</svelte:head>

<!--
  THE PAGE IS A DECLARED SHAPE AND THE CARD OWNS ITS OWN WIDTH. This was `mx-auto max-w-md` on the
  page itself - 448px, a width no scale declares - which is the page column being written by hand.
  The 448 was never wrong FOR THE CARD: a one-decision interstitial should not run the width of a
  catalogue. So the number moved onto the card, where it is a card measurement, and the page takes
  the same column and the same vertical rhythm as every other route.
-->
<PageContainer>
  <div
    class="border-cn-border mx-auto max-w-md space-y-5 rounded-2xl border bg-(--cn-surface) p-8 text-center shadow-sm"
  >
    {#if loading}
      <div class="flex justify-center py-6">
        <LoaderCircle size={28} class="text-accent-icon animate-spin" />
      </div>
    {:else if error || !preview?.valid}
      <div class="flex flex-col items-center gap-3 py-4">
        <CircleAlert size={36} class="text-red-500" />
        <p class="text-text-main text-sm font-semibold">{m.invite_invalid_or_expired()}</p>
        {#if error}<p class="text-text-muted text-xs">{error}</p>{/if}
        <a
          href={resolve('/communities')}
          class="text-cn-dark text-sm font-semibold hover:underline"
        >
          {m.community_join_open_communities()}
        </a>
      </div>
    {:else}
      <div
        class="bg-accent/10 text-cn-dark mx-auto flex h-16 w-16 items-center justify-center overflow-hidden rounded-2xl"
      >
        {#if preview.imageMediaId}
          <img
            src={publicMediaSrc(preview.imageMediaId)}
            alt=""
            class="h-full w-full object-cover"
          />
        {:else}
          <Users size={30} />
        {/if}
      </div>
      <div>
        <p class="text-text-muted text-sm">{m.community_join_invited_text()}</p>
        <h1 class="text-text-main mt-1 text-xl font-bold">{shownName}</h1>
      </div>
      <Button onclick={join} disabled={joining} class="w-full">
        {joining ? m.common_connecting_label() : m.community_join_btn()}
      </Button>
      <a href={resolve('/communities')} class="text-text-muted hover:text-text-main block text-xs">
        {m.common_cancel_button()}
      </a>
    {/if}
  </div>
</PageContainer>
