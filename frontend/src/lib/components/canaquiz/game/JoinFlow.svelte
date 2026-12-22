<script lang="ts">
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { ChevronLeft, ChevronRight, Dices } from '@lucide/svelte';
  import CanaCharacter from '../CanaCharacter.svelte';
  import AnswerShape from './AnswerShape.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import PlayStage from './PlayStage.svelte';
  import {
    GAME_SLOTS,
    DEFAULT_CHARACTER,
    randomCharacter,
    stepGameCharacter,
    type CanaquizCharacter,
  } from '$lib/canaquiz/character';

  /**
   * THE JOIN SCREENS of the mock-up: code, the character picker (six rows), then the pseudonym.
   * A member's pick is saved through `onCharacter`; a guest has no account, so its pick travels
   * with the join itself. The parent does the network call in `onJoin` and throws when it is
   * refused; the message is shown here.
   */
  interface Props {
    initialCode?: string;
    character?: CanaquizCharacter;
    onCharacter?: (character: CanaquizCharacter) => Promise<void> | void;
    onJoin: (code: string, pseudonym: string, character: CanaquizCharacter) => Promise<void>;
    /**
     * Whether this game asks a pseudonym, read once the code is typed. Absent (a guest has no other name), the
     * pseudonym is always asked; given and false, the pseudonym step is skipped and the join sends none.
     */
    needsPseudonym?: (code: string) => Promise<boolean>;
    /** The arrow back to Canari, for a signed-in member; absent for a guest, who has no Canari behind them. */
    backHref?: string;
  }

  let {
    initialCode = '',
    character = DEFAULT_CHARACTER,
    onCharacter,
    onJoin,
    needsPseudonym,
    backHref,
  }: Props = $props();

  let step = $state<'code' | 'pick' | 'pseudo'>('code');
  let typedCode = $state<string | null>(null);
  const code = $derived(typedCode ?? initialCode.toUpperCase());
  let pseudonym = $state('');
  // The picker starts from the account's character, which may arrive after this screen opened.
  let edited = $state<CanaquizCharacter | null>(null);
  const draft = $derived(edited ?? character);
  let spin = $state(0);
  let failure = $state<string | null>(null);
  let busy = $state(false);
  /** False once the game said it takes no pseudonym: the name step is then never shown. */
  let askName = $state(true);

  async function enter(): Promise<void> {
    if (busy) return;
    const clean = code.trim().toUpperCase();
    if (!clean) {
      Log.d('CANAQUIZ', 'join: empty code, staying on the code screen');
      return;
    }
    busy = true;
    failure = null;
    try {
      askName = needsPseudonym ? await needsPseudonym(clean) : true;
      Log.d('CANAQUIZ', `join: pseudonym ${askName ? 'asked' : 'not asked'}`);
      typedCode = clean;
      step = 'pick';
    } catch (err) {
      // A wrong code or a refusal is said on the code screen, before the player picks a character for nothing.
      Log.w('CANAQUIZ', 'join: the code was refused', err);
      failure = err instanceof Error && err.message ? err.message : m.canaquiz_game_join_failed();
    } finally {
      busy = false;
    }
  }

  function randomise(): void {
    edited = randomCharacter(Math.random);
    spin += 1;
    Log.d('CANAQUIZ', 'join: random character');
  }

  async function pickDone(): Promise<void> {
    try {
      await onCharacter?.(draft);
    } catch (err) {
      // The character is cosmetic: a failed save must not keep the player out of the game.
      Log.w('CANAQUIZ', 'join: the character could not be saved, playing with it anyway', err);
    }
    if (askName) step = 'pseudo';
    else await submit('');
  }

  async function go(): Promise<void> {
    const name = pseudonym.trim();
    if (!name) {
      Log.d('CANAQUIZ', 'join: empty pseudonym');
      return;
    }
    await submit(name);
  }

  /** Sends the join; `name` is empty when the game takes no pseudonym. */
  async function submit(name: string): Promise<void> {
    if (busy) return;
    busy = true;
    failure = null;
    try {
      await onJoin(code, name, draft);
    } catch (err) {
      Log.w('CANAQUIZ', 'join refused', err);
      failure = err instanceof Error && err.message ? err.message : m.canaquiz_game_join_failed();
    } finally {
      busy = false;
    }
  }
</script>

<PlayStage {backHref} character={draft} ambient={step === 'code' ? 'full' : 'shapes'}>
  <div class="brand">{m.canaquiz_game_brand_a()}<span>{m.canaquiz_game_brand_b()}</span></div>

  {#if step === 'code'}
    <div class="mid">
      <div class="floaters" aria-hidden="true">
        {#each [0, 1, 2, 3] as i (i)}<AnswerShape index={i} class="jf-fl k{i}" />{/each}
      </div>
      <form
        onsubmit={(e) => {
          e.preventDefault();
          void enter();
        }}
      >
        <label for="cq-code">{m.canaquiz_game_code_label()}</label>
        <Input
          id="cq-code"
          class="jf-code"
          value={code}
          oninput={(e) => (typedCode = e.currentTarget.value)}
          autocomplete="off"
          autocapitalize="characters"
          inputmode="text"
          maxlength="8"
        />
        {#if failure}<p class="err" role="alert">{failure}</p>{/if}
        <Button variant="bare" class="jf-btn big" type="submit" disabled={busy}>
          {m.canaquiz_game_enter()}
        </Button>
      </form>
      <p class="hint">{m.canaquiz_game_scan_hint()}</p>
    </div>
  {:else if step === 'pick'}
    <div class="mid">
      <h2>{m.canaquiz_game_pick_title()}</h2>
      {#key spin}
        <CanaCharacter
          character={draft}
          mood="joy"
          fill
          decorative
          class="jf-pv {spin ? 'spin' : ''}"
        />
      {/key}
      <ul class="slots">
        {#each GAME_SLOTS as slot (slot.field)}
          <li>
            <Button
              variant="bare"
              class="jf-ghost"
              aria-label={m.canaquiz_game_prev_aria({ slot: slot.label() })}
              onclick={() => (edited = stepGameCharacter(draft, slot.field, -1))}
            >
              <ChevronLeft size={18} />
            </Button>
            <span class="nm">
              <b>{slot.names[draft[slot.field]]?.() ?? ''}</b><small>{slot.label()}</small>
            </span>
            <Button
              variant="bare"
              class="jf-ghost"
              aria-label={m.canaquiz_game_next_aria({ slot: slot.label() })}
              onclick={() => (edited = stepGameCharacter(draft, slot.field, 1))}
            >
              <ChevronRight size={18} />
            </Button>
          </li>
        {/each}
      </ul>
      {#if failure}<p class="err" role="alert">{failure}</p>{/if}
      <div class="row">
        <Button variant="bare" class="jf-btn ghostb" onclick={randomise}>
          <Dices size={16} />
          {m.canaquiz_game_random()}
        </Button>
        <Button variant="bare" class="jf-btn" onclick={pickDone}>{m.canaquiz_game_next()}</Button>
      </div>
    </div>
  {:else}
    <div class="mid">
      <CanaCharacter character={draft} mood="joy" fill decorative class="jf-pv" />
      <form
        onsubmit={(e) => {
          e.preventDefault();
          void go();
        }}
      >
        <label for="cq-pseudo">{m.canaquiz_game_pseudo_label()}</label>
        <Input
          id="cq-pseudo"
          class="jf-code small"
          bind:value={pseudonym}
          maxlength="20"
          autocomplete="off"
          placeholder={m.canaquiz_game_pseudo_placeholder()}
        />
        {#if failure}<p class="err" role="alert">{failure}</p>{/if}
        <Button variant="bare" class="jf-btn big" type="submit" disabled={busy}>
          {m.canaquiz_game_go()}
        </Button>
      </form>
      <Button variant="bare" class="jf-link" onclick={() => (step = 'pick')}>
        {m.canaquiz_game_change_char()}
      </Button>
    </div>
  {/if}
</PlayStage>

<style>
  .brand {
    font-family: var(--font-display);
    font-weight: 700;
    font-size: clamp(1.9rem, 1.4rem + 1.4vw, 2.6rem);
    text-align: center;
  }
  .brand span {
    color: var(--cq-b);
  }
  .mid {
    flex: none;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 1rem;
    padding-top: 1.4rem;
    text-align: center;
  }
  form {
    display: flex;
    flex-direction: column;
    gap: 0.7rem;
    width: 100%;
    /* The field has its own ceiling: the button and the label follow it instead of overflowing it. */
    max-width: 22.5rem;
  }
  label {
    font-weight: 700;
    font-size: 0.8125rem;
    text-align: left;
  }
  h2 {
    font-family: var(--font-display);
    font-weight: 600;
    font-size: 1.5rem;
    margin: 0;
  }
  :global(.jf-code) :global(input) {
    height: 3.6rem;
    border-radius: var(--radius-lg);
    border: 1px solid var(--cn-border-field);
    background: var(--cn-surface);
    color: var(--text-main);
    text-align: center;
    font-family: inherit;
    font-weight: 800;
    font-size: 1.625rem;
    letter-spacing: 0.1em;
    text-transform: uppercase;
  }
  :global(.jf-code.small) :global(input) {
    font-size: 1.2rem;
    letter-spacing: 0;
    text-transform: none;
    height: 3.2rem;
  }
  .hint {
    margin: 0;
    color: var(--text-muted);
    font-size: 0.9rem;
  }
  .err {
    margin: 0;
    color: var(--cq-bad);
    font-weight: 700;
  }
  :global(.jf-pv) {
    width: 7rem;
    height: 10.2rem;
  }
  :global(.jf-pv.spin) {
    animation: cq-spin 0.5s ease-out;
  }
  @keyframes cq-spin {
    from {
      transform: rotateY(360deg) scale(0.8);
    }
  }
  .floaters {
    display: flex;
    gap: 0.5rem;
  }
  :global(.jf-fl) {
    width: 1.875rem;
    height: 1.875rem;
    animation: cq-fl 2s ease-in-out infinite;
  }
  :global(.jf-fl.k0) {
    color: var(--cq-a);
  }
  :global(.jf-fl.k1) {
    color: var(--cq-b);
    animation-delay: 0.2s;
  }
  :global(.jf-fl.k2) {
    color: var(--cq-c);
    animation-delay: 0.4s;
  }
  :global(.jf-fl.k3) {
    color: var(--cq-d);
    animation-delay: 0.6s;
  }
  @keyframes cq-fl {
    50% {
      transform: translateY(-0.5rem);
    }
  }
  .slots {
    list-style: none;
    margin: 0;
    padding: 0;
    width: 100%;
    display: flex;
    flex-direction: column;
    gap: 0.25rem;
  }
  .slots li {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 0.5rem;
  }
  .nm {
    display: flex;
    flex-direction: column;
    line-height: 1.15;
  }
  .nm small {
    color: var(--text-muted);
    font-size: 0.75rem;
  }
  :global(.jf-ghost) {
    display: grid;
    place-items: center;
    width: 2.2rem;
    height: 2.2rem;
    border: 0;
    border-radius: 999px;
    background: var(--cn-surface-alt);
    color: var(--text-main);
    cursor: pointer;
  }
  .row {
    display: flex;
    gap: 0.6rem;
  }
  :global(.jf-btn) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 0.4rem;
    height: 2.5rem;
    border: 0;
    border-radius: 999px;
    padding: 0 1.4rem;
    background: var(--cn-yellow);
    color: var(--cq-on-accent);
    font-family: var(--font-display);
    font-weight: 600;
    cursor: pointer;
  }
  :global(.jf-btn.big) {
    height: 3.1rem;
    font-size: 1.1rem;
  }
  :global(.jf-btn.ghostb) {
    background: var(--cn-surface-alt);
    color: var(--text-main);
  }
  :global(.jf-btn):disabled {
    opacity: 0.6;
  }
  :global(.jf-link) {
    border: 0;
    background: none;
    color: var(--text-muted);
    text-decoration: underline;
    cursor: pointer;
  }
  @media (prefers-reduced-motion: reduce) {
    :global(.jf-fl),
    :global(.jf-pv.spin) {
      animation: none;
    }
  }
</style>
