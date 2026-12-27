<script lang="ts">
  import { untrack } from 'svelte';
  import { Bell, BellOff, BellRing, ChevronDown } from '@lucide/svelte';
  import Picker from '$lib/components/ui/Picker.svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { showToast } from '$lib/stores/toast.svelte';
  import {
    bellOptions,
    getBellLevel,
    setBellLevel,
    type BellLevel,
    type BellTargetKind,
  } from '$lib/follows/bell';

  /**
   * THE BELL ON AN ACCOUNT (engagement WP-3, Instagram's): what the reader receives from this person
   * or entity - posts and lives, lives only, or nothing. Drawn by the app (`Picker`: a sheet on a
   * phone, a popover on a wide window), never a native select.
   *
   * The level follows the follow answer (`level`, bindable). The CALLER decides where it is
   * offered (L7): on a person the reader follows (accepted), and on any entity the reader sees,
   * followed or not. It reads its level once mounted and writes on a pick, optimistically: the
   * trigger shows the new level at once and goes back if the server refuses, with a toast that
   * says so.
   */
  interface Props {
    kind: BellTargetKind;
    targetId: string;
    /**
     * Only the glyph of the level (Bell, BellRing, BellOff) in a square target: for a header whose
     * row of actions has no room for a wide select. The accessible name stays the label plus the
     * level, so the choice is still read out.
     */
    iconOnly?: boolean;
    /**
     * The level's read, ALREADY STARTED by a page that knows it will mount this bell once its other
     * reads have ended (an association's page asks it beside them: one round trip less on a slow
     * link). A TAKER, not a value: the page hands the read over ONCE (and forgets it), so a remount
     * - a guest who signs in, a bell remounted after a pick - asks for itself and never reads a
     * promise that predates a write.
     */
    takeInitial?: () => Promise<BellLevel> | undefined;
    /**
     * The level shown, bindable: the page that learns the level changed elsewhere - a re-follow
     * whose answer says the server reset the bell - writes it here and the picker follows, with
     * no second read and no timer. The bell writes it back on its own reads and picks.
     */
    level?: BellLevel;
  }

  let {
    kind,
    targetId,
    iconOnly = false,
    takeInitial,
    level = $bindable<BellLevel>('all'),
  }: Props = $props();
  /** The head start is for the first read only. */
  let headStartSpent = false;

  let loaded = $state(false);
  let saving = $state(false);
  const options = bellOptions();

  $effect(() => {
    const k = kind;
    const id = targetId;
    loaded = false;
    let stale = false;
    const head = headStartSpent ? undefined : untrack(() => takeInitial?.());
    headStartSpent = true;
    const read = head ?? getBellLevel(k, id);
    read
      .then((read) => {
        if (stale) return;
        // RACE: this first read may answer AFTER a re-follow's `bellReset` wrote the default into
        // `level`; the read was asked before the reset, so the page's reset wins by arriving later
        // only when the read is already in - a re-follow cannot happen while the bell is `!loaded`
        // (the page offers Suivre only after its own reads), so no ordering guard is needed here.
        level = read;
        loaded = true;
      })
      .catch((err: unknown) => {
        // The control stays disabled rather than showing a default that may be wrong.
        Log.d('AccountBell: level unreadable', err);
      });
    return () => {
      stale = true;
    };
  });

  async function choose(next: string) {
    const was = level;
    level = next as BellLevel;
    saving = true;
    try {
      level = await setBellLevel(kind, targetId, next as BellLevel);
    } catch (err) {
      Log.d('AccountBell.choose failed', err);
      level = was;
      showToast(m.bell_save_failed());
    } finally {
      saving = false;
    }
  }

  const Icon = $derived(level === 'none' ? BellOff : level === 'lives' ? BellRing : Bell);
</script>

<Picker
  value={level}
  {options}
  onValueChange={(v) => void choose(v)}
  label={m.bell_label()}
  disabled={!loaded || saving}
  triggerClass={
    iconOnly
      ? 'ui-control ui-control--icon bg-cn-surface text-text-main inline-flex min-h-11 w-11 shrink-0 cursor-pointer items-center justify-center transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10'
      : 'ui-control bg-cn-surface text-text-main inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 py-1.5 text-base font-semibold transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-white/10'
  }
>
  {#snippet trigger(selected)}
    <span class="inline-flex items-center gap-2" data-testid="account-bell" data-level={level}>
      <Icon size={16} class="shrink-0" aria-hidden="true" />
      {#if !iconOnly}
        <span>{selected?.label ?? m.bell_label()}</span>
        <ChevronDown size={14} aria-hidden="true" class="text-text-muted" />
      {/if}
    </span>
  {/snippet}
</Picker>
