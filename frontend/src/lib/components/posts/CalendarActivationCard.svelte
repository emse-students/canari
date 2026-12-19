<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { seenHelps } from '$lib/guidance/seenHelps.svelte';
  import { activateTimetable, timetableAccount } from '$lib/timetable/timetableStore.svelte';
  import { timetableErrorText } from '$lib/timetable/api';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';
  import FeedPromptCard from './FeedPromptCard.svelte';

  /**
   * THE CALENDRIER ACTIVATION CARD (owner, 2026-12-19, "comme la carte mail";
   * docs/wiki/timetable.md#the-feed-card): the school mail card's pattern. The Calendrier is a
   * separate section that is OFF until switched on, so this one line offers the switch. Shown only
   * while the account is KNOWN and the section is off; it leaves by itself once the section is on.
   *
   * "Activer" runs the SAME function as the Calendrier page's own button (`activateTimetable`),
   * then lands on /timetable, which offers "Ajouter un lien" (one more hop, to /settings/timetable).
   * It relies on the account being loaded by AppSidebar's `watchTimetableTab` on /posts: until it is
   * known the card stays hidden.
   *
   * DISMISSED MEANS GONE, FROM DURABLE STATE: the help `prompt-calendar-activation` in the
   * account's server-side `help_seen`.
   */
  const visible = $derived(
    seenHelps.ready &&
      !seenHelps.has('prompt-calendar-activation') &&
      timetableAccount()?.enabled === false
  );

  /** The activation failed: said to the person (the card's line), not only logged. */
  let failure = $state<string | null>(null);

  const title = $derived(failure ?? m.timetable_card_text());

  $effect(() => {
    if (visible) Log.d('timetable', 'activation card shown: the section is off');
  });

  async function activate() {
    Log.d('timetable', 'activation card: Activer pressed');
    failure = null;
    try {
      await activateTimetable(null);
    } catch (err) {
      failure = timetableErrorText(err);
      Log.w('timetable', `ERROR: the activation from the card failed: ${String(err)}`);
      return;
    }
    await goto(resolve('/timetable'));
  }

  function dismiss() {
    Log.d('timetable', 'activation card dismissed: recorded as seen');
    seenHelps.markSeen('prompt-calendar-activation');
  }
</script>

{#if visible}
  <FeedPromptCard
    testid="calendar-activation-card"
    {title}
    actionLabel={m.timetable_card_action()}
    onaction={() => void activate()}
    ondismiss={dismiss}
  />
{/if}
