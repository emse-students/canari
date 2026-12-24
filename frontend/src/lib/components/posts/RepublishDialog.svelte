<script lang="ts">
  import Input from '$lib/components/ui/Input.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  /**
   * REPUBLISH OR PROPOSE (D38): pick an association, and the post reaches its audience too.
   *
   * Two modes, one list, because they are one gesture aimed at two kinds of association:
   * - `republish` - one the reader publishes in the name of. The republication is immediate.
   * - `propose` - any other association. It lands in that association's queue, where its
   *   publishers accept or refuse it (`$lib/proposals/api`).
   * - `request` (D38b) - a PERSONAL post: one association the reader publishes in the name of asks
   *   its AUTHOR, who accepts or refuses from `/notifications/requests`. Nothing shows before that.
   *   A refusal is read by its typed `code` (`personalRequestRefusalMessage`).
   * - `own` (D38b amended, 2026-11-29) - the AUTHOR of a personal post republishes it as one of
   *   their associations, at once: the request's route and picker, the author's ask being their
   *   consent (`ownRepublishCandidates`).
   *
   * The lists are what is OFFERED (`$lib/posts/republication`); the server checks every choice again,
   * and its 409 (already carried, already proposed) is read by STATUS, never by message.
   */
  import Modal from '$lib/components/shared/Modal.svelte';
  import AssociationAvatar from '$lib/components/shared/AssociationAvatar.svelte';
  import { listAssociations, listMyAssociations, type Association } from '$lib/associations/api';
  import { associationDescriptions } from '$lib/associations/selectGroups';
  import {
    proposeRepublication,
    republishPost,
    requestPersonalRepublication,
    type PostEntity,
  } from '$lib/posts/api';
  import {
    ownRepublishCandidates,
    personalRequestCandidates,
    personalRequestRefusalMessage,
    proposalCandidates,
    republishCandidates,
  } from '$lib/posts/republication';
  import { refusalCode, refusalStatus } from '$lib/utils/apiRefusal';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  type RepublishMode = 'republish' | 'propose' | 'request' | 'own';

  interface Props {
    /** Which dialog is open, or `null` for closed. */
    mode: RepublishMode | null;
    /** The post being republished, proposed, or asked about. */
    post: PostEntity;
    onClose: () => void;
    /** Called after the server accepted the write, with the association chosen. */
    onDone: (mode: RepublishMode, association: Association) => void;
  }

  let { mode, post, onClose, onDone }: Props = $props();

  let candidates = $state<Association[]>([]);
  let loading = $state(false);
  let loadFailed = $state(false);
  let selected = $state<string | null>(null);
  let query = $state('');
  let submitting = $state(false);
  let errorMessage = $state('');

  /** The small line telling homonyms apart among the associations offered (disambiguate.ts). */
  const descriptions = $derived(associationDescriptions(candidates));

  const visible = $derived.by(() => {
    const q = query.trim().toLowerCase();
    return q ? candidates.filter((a) => a.name.toLowerCase().includes(q)) : candidates;
  });

  // Each opening reloads its own list and forgets the previous choice: the two modes offer
  // different associations, and a republication made meanwhile changes both.
  $effect(() => {
    if (!mode) return;
    const opened = mode;
    selected = null;
    query = '';
    errorMessage = '';
    loadFailed = false;
    loading = true;
    let cancelled = false;
    const load =
      opened === 'republish'
        ? (isGlobalAdmin() ? listAssociations() : listMyAssociations()).then((mine) =>
            republishCandidates(mine, post, isGlobalAdmin())
          )
        : opened === 'request'
          ? // The memberships, for an administrator too: asking an author needs a HELD flag.
            listMyAssociations().then((mine) => personalRequestCandidates(mine, post))
          : opened === 'own'
            ? listMyAssociations().then((mine) => ownRepublishCandidates(mine, post))
            : listAssociations().then((all) => proposalCandidates(all, post));
    load
      .then((list) => {
        if (!cancelled) candidates = list;
      })
      .catch((e: unknown) => {
        Log.d('RepublishDialog', `candidate list failed (${opened}): ${String(e)}`);
        if (!cancelled) loadFailed = true;
      })
      .finally(() => {
        if (!cancelled) loading = false;
      });
    return () => {
      cancelled = true;
    };
  });

  async function submit() {
    const chosen = candidates.find((a) => a.id === selected);
    if (!mode || !chosen) return;
    const acting = mode;
    submitting = true;
    errorMessage = '';
    Log.d('RepublishDialog', `${acting} post=${post.id.slice(0, 8)} as=${chosen.id.slice(0, 8)}`);
    try {
      if (acting === 'republish') await republishPost(post.id, chosen.id);
      else if (acting === 'request' || acting === 'own') {
        await requestPersonalRepublication(post.id, chosen.id);
      } else await proposeRepublication(post.id, chosen.id);
      showToast(
        acting === 'republish' || acting === 'own'
          ? m.post_republish_done()
          : acting === 'request'
            ? m.post_request_done()
            : m.post_propose_done(),
        'info'
      );
      onDone(acting, chosen);
    } catch (e: unknown) {
      const status = refusalStatus(e);
      const code = refusalCode(e);
      Log.d('RepublishDialog', `${acting} refused: status=${status} code=${code} ${String(e)}`);
      if (acting === 'request' || acting === 'own') {
        errorMessage = personalRequestRefusalMessage(code, status);
      } else errorMessage = status === 409 ? m.post_republish_conflict() : m.post_republish_error();
    } finally {
      submitting = false;
    }
  }
</script>

<Modal
  open={mode !== null}
  {onClose}
  title={mode === 'propose'
    ? m.post_propose_dialog_title()
    : mode === 'request'
      ? m.post_request_dialog_title()
      : m.post_republish_dialog_title()}
  maxWidth="max-w-sm"
  dismissible={!submitting}
>
  <div class="space-y-4 px-1 pb-2">
    <p class="text-text-muted text-sm">
      {mode === 'propose'
        ? m.post_propose_dialog_hint()
        : mode === 'request'
          ? m.post_request_dialog_hint()
          : mode === 'own'
            ? m.post_republish_own_dialog_hint()
            : m.post_republish_dialog_hint()}
    </p>

    {#if candidates.length > 6}
      <Input
        type="search"
        bind:value={query}
        aria-label={m.post_republish_search_placeholder()}
        placeholder={m.post_republish_search_placeholder()}
        class="w-full"
      />
    {/if}

    {#if loading}
      <div class="flex justify-center py-4">
        <div
          class="border-accent-icon h-6 w-6 animate-spin rounded-full border-4 border-t-transparent"
        ></div>
      </div>
    {:else if loadFailed}
      <p class="text-red-err text-sm">{m.common_load_error()}</p>
    {:else if visible.length === 0}
      <p class="text-text-muted py-2 text-sm">{m.post_republish_no_candidate()}</p>
    {:else}
      <div class="max-h-72 space-y-2 overflow-y-auto">
        {#each visible as a (a.id)}
          <Button
            variant="bare"
            class="border-cn-border text-text-main hover:border-accent-icon flex w-full items-center gap-3 rounded-xl border px-3 py-2 text-left text-sm transition-colors disabled:opacity-40 {selected ===
            a.id
              ? 'border-accent-icon bg-accent/10'
              : ''}"
            aria-pressed={selected === a.id}
            onclick={() => (selected = a.id)}
            disabled={submitting}
          >
            <AssociationAvatar
              id={a.id}
              name={a.name}
              logoUrl={a.logoUrl}
              size="sm"
              shape="circle"
            />
            <span class="min-w-0 flex-1 truncate">
              {a.name}
              {#if descriptions.get(a.id)}
                <span class="text-text-muted block text-xs">{descriptions.get(a.id)}</span>
              {/if}
            </span>
          </Button>
        {/each}
      </div>
    {/if}

    {#if errorMessage}
      <p class="text-red-err text-sm">{errorMessage}</p>
    {/if}

    <div class="flex justify-end gap-2 pt-1">
      <Button
        variant="bare"
        class="text-text-muted rounded-xl px-4 py-2 text-sm font-semibold transition-colors hover:bg-black/5"
        onclick={onClose}
        disabled={submitting}
      >
        {m.common_cancel_button()}
      </Button>
      <Button
        variant="bare"
        class="bg-accent text-on-accent hover:bg-accent-hover rounded-xl px-4 py-2 text-sm font-semibold transition-colors disabled:opacity-40"
        onclick={submit}
        disabled={submitting || !selected}
      >
        {mode === 'propose'
          ? m.post_propose_submit()
          : mode === 'request'
            ? m.post_request_submit()
            : m.post_republish_submit()}
      </Button>
    </div>
  </div>
</Modal>
