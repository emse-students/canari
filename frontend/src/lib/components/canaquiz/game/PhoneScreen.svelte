<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import CanaCharacter from '../CanaCharacter.svelte';
  import AnswerShape from './AnswerShape.svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Confetti from './Confetti.svelte';
  import PlayStage from './PlayStage.svelte';
  import QuestionImage from './QuestionImage.svelte';
  import PinStage from './PinStage.svelte';
  import type { PinPoint } from '$lib/canaquiz/pinView';
  import { MAX_OPEN_ANSWER_LENGTH, MAX_TYPED_ANSWER_LENGTH } from '$lib/canaquiz/limits';
  import { isComplete, pickPosition, undoPick } from '$lib/canaquiz/orderPick';
  import { sliderStart } from '$lib/canaquiz/sliderView';
  import ChoiceImage from './ChoiceImage.svelte';
  import BrainstormAnswer from './BrainstormAnswer.svelte';
  import BrainstormReveal from './BrainstormReveal.svelte';
  import { phoneStep } from '$lib/canaquiz/brainstormView';
  import type { CanaquizCharacter } from '$lib/canaquiz/character';
  import type { AnswerBody, GameState } from '$lib/canaquiz/gameTypes';
  import {
    countSecondsLeft,
    modeLayout,
    phoneView,
    podiumHeadline,
    rankingNote,
    rankLabel,
    remainingMs,
    standingLine,
    standingText,
    timeFraction,
  } from '$lib/canaquiz/gameView';

  /**
   * THE PLAYER'S PHONE SCREENS, drawn as the owner's mock-up of 2026-12-15: lobby, question (four
   * coloured shapes), sent, win/lose/poll reveal, ranking with the gap to the one ahead, final.
   * It draws the game state it is given and sends an answer through `onAnswer`; the clock is the server's.
   * docs/wiki/frontend/modules/canaquiz.md, "The game screens".
   */
  interface Props {
    game: GameState;
    character: CanaquizCharacter;
    /** `Date.now()` when `game` arrived, to age the server's `serverNow`. */
    fetchedAt: number;
    onAnswer: (answer: AnswerBody) => Promise<void> | void;
    /** An answer being sent: the tiles ignore further taps. */
    busy?: boolean;
    /** Skip every animation to its end (tests, screenshots, prefers-reduced-motion). */
    still?: boolean;
    /** The arrow back to Canari, for a signed-in member; absent for a guest. */
    backHref?: string;
  }

  let {
    game,
    character,
    fetchedAt,
    onAnswer,
    busy = false,
    still = false,
    backHref,
  }: Props = $props();

  let tick = $state(Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;
  let reduced = $state(false);
  let typed = $state('');
  let shownScore = $state(0);
  let frame = 0;
  const calm = $derived(still || reduced);

  onMount(() => {
    reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    timer = setInterval(() => (tick = Date.now()), 200);
  });
  onDestroy(() => {
    if (timer) clearInterval(timer);
    if (frame) cancelAnimationFrame(frame);
  });

  const elapsed = $derived(Math.max(0, tick - fetchedAt));
  const view = $derived(phoneView(game, elapsed));
  const countLeft = $derived(countSecondsLeft(game, elapsed));
  const layout = $derived(modeLayout(game.mode));
  const question = $derived(game.question);
  const me = $derived(game.me);
  const standing = $derived(game.ranking?.me ?? null);
  const left = $derived(game.status === 'question' ? remainingMs(game, elapsed) : 0);
  const fraction = $derived(timeFraction(left, question?.timeLimitSec ?? 0));
  const seconds = $derived(Math.ceil(left / 1000));
  const choices = $derived(question?.choices ?? []);
  const isCloud = $derived(question?.kind === 'word_cloud');
  /** A typed answer, a word cloud and an open answer share the text box; only the label, the length and the scoring differ. */
  const isOpen = $derived(question?.kind === 'open_answer');
  const isTyped = $derived(question?.kind === 'typed_answer' || isCloud || isOpen);
  const isTrueFalse = $derived(question?.kind === 'true_false');
  const isOrdering = $derived(question?.kind === 'ordering');
  const orderItems = $derived(question?.items ?? []);
  const isSlider = $derived(question?.kind === 'slider');
  /** A pin and a drop pin are answered by tapping the picture, which the phone draws in EVERY mode. */
  const isPin = $derived(question?.kind === 'pin' || question?.kind === 'drop_pin');
  /** The caller's pin on the picture; cleared when the question changes. */
  let pinPoint = $state<PinPoint | null>(null);
  $effect(() => {
    void game.index;
    pinPoint = null;
  });
  const isScale = $derived(question?.kind === 'scale');
  /** A brainstorm draws its own three steps (collect, group, vote); it is never in `sent`, which has no step. */
  const isBrainstorm = $derived(question?.kind === 'brainstorm');
  /** The vote and the collect step are timed; the group step has no timer (`closesAt` is null). */
  const brainstormTimed = $derived(game.closesAt != null);
  /** Scale: every value the player may tap, from the lowest to the highest. */
  const scaleValues = $derived(
    isScale
      ? Array.from(
          { length: (question?.max ?? 0) - (question?.min ?? 0) + 1 },
          (_, i) => (question?.min ?? 0) + i
        )
      : []
  );
  /** Slider: where the thumb is; back to the middle when the question changes. */
  let sliderValue = $state(0);
  $effect(() => {
    void game.index;
    sliderValue = sliderStart(question?.min ?? 0, question?.max ?? 0);
  });
  /** Ordering: the positions tapped so far, first rank first; cleared when the question changes. */
  let picked = $state<number[]>([]);
  $effect(() => {
    void game.index;
    picked = [];
  });
  const tileCount = $derived(isTrueFalse ? 2 : isOrdering ? orderItems.length : choices.length);
  const result = $derived(me?.result ?? null);
  const isPoll = $derived(game.reveal != null && !game.reveal.scored);
  const surface = $derived(
    view === 'finished'
      ? 'party'
      : view === 'reveal'
        ? isPoll
          ? 'party'
          : result?.correct
            ? 'win'
            : 'lose'
        : ''
  );
  const mood = $derived(
    view === 'sent' || view === 'count'
      ? 'think'
      : view === 'reveal'
        ? isPoll
          ? 'happy'
          : result?.correct
            ? 'joy'
            : 'worried'
        : view === 'lobby' || view === 'finished'
          ? 'joy'
          : 'happy'
  );
  const correctText = $derived.by(() => {
    const correct = game.reveal?.correct;
    if (!correct || !question) return '';
    if (game.reveal?.kind === 'typed_answer') return (correct as string[]).join(', ');
    if (game.reveal?.kind === 'slider') return String(correct[0]);
    if (game.reveal?.kind === 'ordering') {
      return (correct as number[]).map((pos) => orderItems[pos] ?? '').join(' > ');
    }
    if (isTrueFalse)
      return String(correct[0]) === '0' ? m.canaquiz_tf_true() : m.canaquiz_tf_false();
    return (correct as number[]).map((i) => choices[i]).join(', ');
  });
  /** The text of the choice the player picked, for a poll reveal. */
  const pollChoice = $derived.by(() => {
    const picked = result?.choices?.[0];
    return picked == null ? '' : (choices[picked] ?? '');
  });
  const line = $derived(standingText(standingLine(standing)));
  const headline = $derived(podiumHeadline(standing));
  const note = $derived(rankingNote(standing, game.index + 1 >= game.questionCount));

  /** Counts the score up to its true value; the final number is always written, whatever the frames did. */
  $effect(() => {
    const target = standing?.points ?? 0;
    if (view !== 'ranking' && view !== 'finished') return;
    if (calm) {
      shownScore = target;
      return;
    }
    const from = Math.max(0, target - (result?.gained ?? 0));
    const t0 = performance.now();
    const step = (now: number) => {
      const k = Math.min(1, (now - t0) / 900);
      shownScore = Math.round(from + (target - from) * k);
      if (k < 1) frame = requestAnimationFrame(step);
      else shownScore = target;
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  });

  function send(answer: AnswerBody): void {
    if (busy) {
      Log.d('CANAQUIZ', 'tap ignored, an answer is already being sent');
      return;
    }
    Log.d('CANAQUIZ', 'phone sends an answer');
    void onAnswer(answer);
  }

  function submitTyped(): void {
    const text = typed.trim();
    if (!text) {
      Log.d('CANAQUIZ', 'empty typed answer, nothing sent');
      return;
    }
    send({ text });
  }

  function pickOrder(i: number): void {
    const next = pickPosition(picked, i, orderItems.length);
    if (next.length === picked.length) {
      Log.d('CANAQUIZ', 'order tap ignored, position already placed');
      return;
    }
    picked = next;
    if (isComplete(picked, orderItems.length)) send({ order: picked });
  }

  function submitSlider(): void {
    Log.d('CANAQUIZ', 'phone sends a slider value');
    send({ value: sliderValue });
  }

  function submitPin(): void {
    if (!pinPoint) {
      Log.d('CANAQUIZ', 'no pin placed, nothing sent');
      return;
    }
    Log.d('CANAQUIZ', 'phone sends a pin');
    send({ x: pinPoint.x, y: pinPoint.y });
  }

  function tapScale(value: number): void {
    Log.d('CANAQUIZ', 'phone sends a scale value');
    send({ value });
  }

  function undoOrder(): void {
    Log.d('CANAQUIZ', 'phone undoes the last order pick');
    picked = undoPick(picked);
  }

  function tap(i: number): void {
    send(isTrueFalse ? { value: i === 0 } : { choices: [i] });
  }
</script>

<PlayStage
  {surface}
  {character}
  {backHref}
  ambient={view === 'question' || view === 'sent' ? 'sides' : 'shapes'}
  still={calm}
>
  <div class="scr" data-view={view} data-surface={surface}>
    {#if view === 'removed'}
      <div class="mid">
        <div class="brand">{m.canaquiz_game_brand_a()}<span>{m.canaquiz_game_brand_b()}</span></div>
        <p class="hint">{m.canaquiz_game_removed()}</p>
      </div>
    {:else if view === 'count'}
      <div class="mid" data-count={countLeft}>
        <CanaCharacter
          {character}
          mood="think"
          fill
          decorative
          class="ph-who {calm ? '' : 'bob'}"
        />
        <p class="hint">
          {m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}
        </p>
        <h2>{m.canaquiz_game_count_ready()}</h2>
        {#if layout.phoneShowsText && question}<p class="hint count-q">{question.prompt}</p>{/if}
      </div>
    {:else if view === 'lobby'}
      <div class="mid">
        <CanaCharacter {character} {mood} fill decorative class="ph-who {calm ? '' : 'bob'}" />
        <h2>{m.canaquiz_game_lobby_in({ name: me?.name ?? '' })}</h2>
        <p class="hint">{m.canaquiz_game_lobby_hint()}</p>
      </div>
    {:else if isBrainstorm && (view === 'question' || view === 'sent') && phoneStep(game)}
      <div class="top">
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
        {#if brainstormTimed}<b>{m.canaquiz_game_seconds({ s: seconds })}</b>{/if}
      </div>
      {#if brainstormTimed}
        <div class="pbar"><i style="width:{fraction * 100}%"></i></div>
      {/if}
      {#if layout.phoneShowsText}
        <h2 class="qt">{question?.prompt}</h2>
      {/if}
      <BrainstormAnswer {game} {busy} {onAnswer} />
    {:else if view === 'question' && question}
      <div class="top">
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
        <b>{m.canaquiz_game_seconds({ s: seconds })}</b>
      </div>
      <div class="pbar"><i style="width:{fraction * 100}%"></i></div>
      {#if layout.phoneShowsText}
        <h2 class="qt">{question.prompt}</h2>
        {#if !isPin}<QuestionImage imageUrl={question.imageUrl} alt={question.imageAlt} />{/if}
      {/if}
      {#if isPin}
        {#if !layout.phoneShowsText}<h2 class="qt">{question.prompt}</h2>{/if}
        <p class="hint">
          {question.kind === 'pin' ? m.canaquiz_pin_hint() : m.canaquiz_pin_hint_drop()}
        </p>
        <PinStage
          imageUrl={question.imageUrl}
          alt={question.imageAlt}
          marker={pinPoint}
          label={m.canaquiz_pin_answer_label()}
          onPlace={(p) => (pinPoint = p)}
        />
        <Button variant="bare" class="ph-btn big" disabled={busy || !pinPoint} onclick={submitPin}>
          {m.canaquiz_game_send()}
        </Button>
      {:else if isTyped}
        <form
          class="typed"
          onsubmit={(e) => {
            e.preventDefault();
            submitTyped();
          }}
        >
          <label for="cq-typed">
            {isCloud
              ? m.canaquiz_game_cloud_label()
              : isOpen
                ? m.canaquiz_game_open_label()
                : m.canaquiz_game_typed_label()}
          </label>
          <Input
            id="cq-typed"
            class="ph-typed"
            bind:value={typed}
            maxlength={isOpen ? MAX_OPEN_ANSWER_LENGTH : MAX_TYPED_ANSWER_LENGTH}
            autocomplete="off"
          />
          <Button variant="bare" class="ph-btn big" type="submit" disabled={busy}>
            {m.canaquiz_game_send()}
          </Button>
          <small>
            {isOpen ? m.canaquiz_game_open_limit() : m.canaquiz_game_typed_limit()}
          </small>
        </form>
      {:else if isSlider}
        <div class="slider">
          <output class="sv" aria-live="polite">{sliderValue}</output>
          <input
            class="sr"
            type="range"
            min={question?.min}
            max={question?.max}
            step="1"
            bind:value={sliderValue}
            aria-label={m.canaquiz_game_slider_label()}
            disabled={busy}
          />
          <div class="sb"><span>{question?.min}</span><span>{question?.max}</span></div>
          <Button variant="bare" class="ph-btn big" disabled={busy} onclick={submitSlider}>
            {m.canaquiz_game_send()}
          </Button>
        </div>
      {:else if isScale}
        <div class="scale" role="group" aria-label={m.canaquiz_game_scale_group()}>
          <div class="sc-row">
            {#each scaleValues as v (v)}
              <Button
                variant="bare"
                class="sc-tap"
                disabled={busy}
                aria-label={m.canaquiz_game_scale_label({ value: v })}
                onclick={() => tapScale(v)}
              >
                {v}
              </Button>
            {/each}
          </div>
          <div class="sb">
            <span>{question?.minLabel ?? ''}</span><span>{question?.maxLabel ?? ''}</span>
          </div>
        </div>
      {:else if isOrdering}
        <p class="hint">{m.canaquiz_game_order_hint()}</p>
        <div class="tiles">
          {#each orderItems as item, i (i)}
            <Button
              variant="bare"
              class="ph-tile ph-k{i % 4} {calm ? '' : 'in'}"
              style="animation-delay:{i * 60}ms"
              disabled={busy || picked.includes(i)}
              onclick={() => pickOrder(i)}
            >
              <AnswerShape index={i} class="ph-tsh" />
              {#if layout.phoneShowsText}<span class="tx">{item}</span>{/if}
              {#if picked.includes(i)}<span class="ordn">{picked.indexOf(i) + 1}</span>{/if}
            </Button>
          {/each}
        </div>
        <Button
          variant="bare"
          class="ph-btn"
          disabled={busy || picked.length === 0}
          onclick={undoOrder}
        >
          {m.canaquiz_game_order_undo()}
        </Button>
      {:else}
        <div class={['tiles', { one: tileCount === 2 }]}>
          {#each { length: tileCount } as _, i (i)}
            <Button
              variant="bare"
              class="ph-tile ph-k{i % 4} {calm ? '' : 'in'}"
              style="animation-delay:{i * 60}ms"
              disabled={busy}
              onclick={() => tap(i)}
            >
              <AnswerShape index={i} class="ph-tsh" />
              {#if !isTrueFalse && layout.phoneShowsText}
                <ChoiceImage imageUrl={question?.choiceImages?.[i]} alt={choices[i]} />
              {/if}
              {#if layout.phoneShowsText || tileCount === 2}
                <span class="tx">
                  {isTrueFalse
                    ? i === 0
                      ? m.canaquiz_tf_true()
                      : m.canaquiz_tf_false()
                    : choices[i]}
                </span>
              {/if}
            </Button>
          {/each}
        </div>
      {/if}
    {:else if view === 'sent'}
      <!-- The timer stays on screen after the answer, like the mock-up: the round is still running. -->
      <div class="top">
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
        <b>{m.canaquiz_game_seconds({ s: seconds })}</b>
      </div>
      <div class="pbar"><i style="width:{fraction * 100}%"></i></div>
      <div class="mid">
        <CanaCharacter
          {character}
          mood="think"
          fill
          decorative
          class="ph-who {calm ? '' : 'bob'}"
        />
        <h2>{m.canaquiz_game_sent()}</h2>
        <p class="hint">{m.canaquiz_game_sent_wait()}</p>
      </div>
    {:else if view === 'reveal'}
      <div class="mid">
        <CanaCharacter {character} {mood} fill decorative class="ph-who {calm ? '' : 'bob'}" />
        {#if game.reveal?.brainstorm}
          <BrainstormReveal reveal={game.reveal.brainstorm} gained={result?.gained ?? 0} />
        {:else if isPoll}
          <h2>{m.canaquiz_game_poll_thanks()}</h2>
          <p class="hint">
            {#if game.reveal?.kind === 'word_cloud'}
              {me?.answered ? m.canaquiz_game_cloud_sent() : m.canaquiz_game_poll_none()}
            {:else if game.reveal?.kind === 'scale'}
              {me?.answered ? m.canaquiz_game_scale_sent() : m.canaquiz_game_poll_none()}
            {:else if game.reveal?.kind === 'drop_pin'}
              {me?.answered ? m.canaquiz_pin_sent_drop() : m.canaquiz_game_poll_none()}
            {:else if game.reveal?.kind === 'open_answer'}
              {me?.answered ? m.canaquiz_game_open_sent() : m.canaquiz_game_poll_none()}
            {:else}
              {pollChoice
                ? m.canaquiz_game_poll_chose({ choice: pollChoice })
                : m.canaquiz_game_poll_none()}
            {/if}
          </p>
        {:else if result?.correct}
          <h2>{m.canaquiz_game_right()}</h2>
          <div class="gain {calm ? '' : 'pop'}">+{result.gained}</div>
          {#if result.streak >= 2}
            <div class="pill">
              {m.canaquiz_game_streak_pill({ n: result.streak })}
            </div>
          {/if}
          {#if result.answerMs != null}
            <p class="hint">
              {m.canaquiz_game_answered_in({
                s: (result.answerMs / 1000).toFixed(1).replace('.', ','),
              })}
            </p>
          {/if}
        {:else}
          <h2>{me?.answered ? m.canaquiz_game_wrong() : m.canaquiz_game_timeout()}</h2>
          {#if correctText}
            <div class="pill">
              {m.canaquiz_game_right_answer({ answers: correctText })}
            </div>
          {/if}
        {/if}
        {#if game.reveal?.pins}
          <PinStage
            imageUrl={question?.imageUrl}
            alt={question?.imageAlt}
            area={game.reveal.area ?? null}
            pins={game.reveal.pins}
          />
        {/if}
      </div>
    {:else if view === 'slide'}
      <div class="mid">
        {#if layout.phoneShowsText && question}
          <h2>{question.prompt}</h2>
          <QuestionImage imageUrl={question.imageUrl} alt={question.imageAlt} />
          {#if question.body}<p class="hint">{question.body}</p>{/if}
        {:else}
          <h2>{m.canaquiz_game_watch()}</h2>
        {/if}
      </div>
    {:else if view === 'ranking'}
      <div class="mid">
        <CanaCharacter
          {character}
          mood={standing && standing.rank <= 3 ? 'joy' : 'happy'}
          fill
          decorative
          class="ph-who {calm ? '' : 'bob'}"
        />
        <div class="after">{m.canaquiz_game_after({ n: game.index + 1 })}</div>
        <div class="score">{shownScore}</div>
        <div class="after">{m.canaquiz_game_points()}</div>
        <div class="pill rank">
          {#if standing && note === 'rank' && standing.of != null}
            {m.canaquiz_game_you_are({ rank: rankLabel(standing.rank), n: standing.of })}
          {:else if note === 'last'}
            {m.canaquiz_game_last_done()}
          {:else}
            {m.canaquiz_game_encourage()}
          {/if}
        </div>
        {#if line}<p class="hint">{line}</p>{/if}
        {#if standing && standing.streak >= 2}
          <div class="pill hot">{m.canaquiz_game_streak_long({ n: standing.streak })}</div>
        {/if}
      </div>
    {:else if view === 'finished'}
      <div class="mid">
        <CanaCharacter {character} mood="joy" fill decorative class="ph-who {calm ? '' : 'bob'}" />
        <h2>
          {headline === 'win'
            ? m.canaquiz_game_final_win()
            : headline === 'podium'
              ? m.canaquiz_game_final_podium()
              : m.canaquiz_game_final_thanks()}
        </h2>
        <div class="score">{shownScore}</div>
        <div class="after">
          {standing && standing.of != null && standing.rank > 3
            ? m.canaquiz_game_final_points({ rank: rankLabel(standing.rank), n: standing.of })
            : m.canaquiz_game_points()}
        </div>
      </div>
      {#if !calm && headline !== 'thanks'}<Confetti count={60} seed={game.index + 3} />{/if}
    {/if}
  </div>
</PlayStage>

<style>
  .scr {
    flex: 1;
    display: flex;
    flex-direction: column;
    width: 100%;
    box-sizing: border-box;
  }
  .mid {
    flex: 1;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.6rem;
    text-align: center;
  }
  .brand {
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 1.9rem;
    text-align: center;
  }
  .brand span {
    color: var(--cq-b);
  }
  .count-q {
    font-size: 1.1rem;
    font-weight: 700;
    opacity: 1;
  }
  h2 {
    font-family: var(--font-display);
    font-weight: 600;
    font-size: 1.6rem;
    line-height: 1.15;
    margin: 0;
  }
  .qt {
    font-size: 1.3rem;
    margin: 0.9rem 0 0.4rem;
  }
  .hint {
    margin: 0;
    font-size: 0.95rem;
    opacity: 0.85;
    max-width: 20rem;
  }
  :global(.ph-who) {
    width: 8.5rem;
    height: 12.4rem;
  }
  @media (min-width: 48rem) {
    :global(.ph-who) {
      width: 11rem;
      height: 16rem;
    }
  }
  :global(.ph-who.bob) {
    animation: cq-phone-bob 2.2s ease-in-out infinite;
  }
  @keyframes cq-phone-bob {
    50% {
      transform: translateY(-0.5rem);
    }
  }
  .top {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    font-weight: 700;
    font-size: 0.9rem;
    color: var(--text-muted);
  }
  .top b {
    font-family: var(--font-display);
    font-size: 1.3rem;
    color: var(--text-main);
  }
  .pbar {
    height: 0.5rem;
    border-radius: 999px;
    background: var(--cn-surface-alt);
    margin: 0.4rem 0 0.2rem;
    overflow: hidden;
  }
  .pbar i {
    display: block;
    height: 100%;
    border-radius: 999px;
    background: linear-gradient(90deg, var(--cq-c), var(--cq-d), var(--cq-a));
    background-size: 26rem 100%;
    transition: width 0.25s linear;
  }
  .tiles {
    flex: 1;
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 1fr;
    gap: 0.7rem;
    margin-top: 0.7rem;
  }
  .tiles.one {
    grid-template-columns: 1fr;
  }
  :global(.ph-tile) {
    position: relative;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: 0.5rem;
    min-height: 7rem;
    border: 0;
    border-radius: var(--radius-2xl);
    color: var(--cq-white);
    font-family: var(--font-display);
    font-weight: 600;
    font-size: 1.05rem;
    box-shadow: var(--cq-lift);
    cursor: pointer;
  }
  :global(.ph-tile:active:not(:disabled)) {
    transform: translateY(0.2rem);
    box-shadow: var(--cq-lift-pressed);
  }
  :global(.ph-tile:disabled) {
    opacity: 0.7;
    cursor: default;
  }
  :global(.ph-tile.in) {
    animation: cq-tile-in 0.35s both;
  }
  @keyframes cq-tile-in {
    from {
      opacity: 0;
      transform: scale(0.85);
    }
  }
  :global(.ph-k0) {
    background: var(--cq-a);
  }
  :global(.ph-k1) {
    background: var(--cq-b);
  }
  :global(.ph-k2) {
    background: var(--cq-c);
  }
  :global(.ph-k3) {
    background: var(--cq-d);
    color: var(--cq-on-accent);
  }
  :global(.ph-tsh) {
    width: 2.6rem;
    height: 2.6rem;
  }
  .ordn {
    position: absolute;
    top: 0.4rem;
    right: 0.5rem;
    min-width: 1.8rem;
    height: 1.8rem;
    display: grid;
    place-items: center;
    border-radius: 999px;
    background: var(--cn-surface);
    color: var(--text-main);
    font-weight: 800;
  }
  .tx {
    padding: 0 0.5rem;
    overflow-wrap: anywhere;
  }
  .typed {
    display: flex;
    flex-direction: column;
    gap: 0.6rem;
    margin-top: 1.4rem;
  }
  .typed label {
    font-weight: 700;
  }
  .typed :global(.ph-typed) :global(input) {
    height: 3.2rem;
    border-radius: var(--radius-2xl);
    border: 2px solid var(--cn-border-field);
    background: var(--cn-surface);
    color: var(--text-main);
    font-size: 1.2rem;
    padding: 0 1rem;
  }
  .slider {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    margin-top: 1.4rem;
    align-items: stretch;
  }
  .sv {
    font-family: var(--font-display);
    font-size: 2.4rem;
    font-weight: 800;
    text-align: center;
  }
  .sr {
    width: 100%;
    height: 2.4rem;
    accent-color: var(--cq-a);
  }
  .sb {
    display: flex;
    justify-content: space-between;
    color: var(--text-muted);
  }
  .scale {
    display: flex;
    flex-direction: column;
    gap: 0.8rem;
    margin-top: 1.4rem;
  }
  .sc-row {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(3rem, 1fr));
    gap: 0.5rem;
  }
  .sc-row :global(.sc-tap) {
    height: 3.4rem;
    border: 0;
    border-radius: var(--radius-2xl);
    background: var(--cn-yellow);
    color: var(--cq-on-accent);
    font-family: var(--font-display);
    font-size: 1.4rem;
    font-weight: 800;
    cursor: pointer;
  }
  .typed small {
    color: var(--text-muted);
  }
  :global(.ph-btn) {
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
  :global(.ph-btn.big) {
    height: 3.1rem;
    font-size: 1.1rem;
  }
  .gain {
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 3rem;
  }
  .gain.pop {
    animation: cq-pop 0.5s cubic-bezier(0.2, 1.6, 0.4, 1) both;
  }
  @keyframes cq-pop {
    from {
      transform: scale(0.3);
      opacity: 0;
    }
  }
  .pill {
    display: inline-block;
    padding: 0.35rem 0.9rem;
    border-radius: 999px;
    background: rgb(255 255 255 / 0.22);
    font-weight: 700;
    font-size: 0.95rem;
  }
  .pill.rank {
    background: var(--cn-surface);
    color: var(--text-main);
    border-radius: var(--radius-2xl);
    padding: 0.75rem 1.1rem;
    box-shadow: inset 0 0 0 1px var(--cn-border-field);
    font-weight: 800;
    font-size: 1rem;
  }
  /* A darker chip on the green and red reveals, so its white text keeps its contrast. */
  .scr[data-surface='win'] .pill,
  .scr[data-surface='lose'] .pill {
    background: rgb(0 0 0 / 0.24);
  }
  .pill.hot {
    background: var(--cq-a);
    color: var(--cq-on-accent);
  }
  .score {
    font-family: var(--font-display);
    font-weight: 700;
    font-size: 4.2rem;
    line-height: 1;
  }
  .after {
    font-weight: 700;
    color: var(--text-muted);
  }
  .scr[data-surface='party'] .after {
    color: var(--cq-on-accent);
    opacity: 0.8;
  }
  @media (prefers-reduced-motion: reduce) {
    :global(.ph-tile.in),
    .gain.pop,
    :global(.ph-who.bob) {
      animation: none;
    }
  }
</style>
