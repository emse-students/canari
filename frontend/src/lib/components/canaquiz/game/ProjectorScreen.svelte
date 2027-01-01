<script lang="ts">
  import { onDestroy, onMount } from 'svelte';
  import { m } from '$lib/paraglide/messages';
  import { Log } from '$lib/utils/Log';
  import { Check } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import CanaCharacter from '../CanaCharacter.svelte';
  import AnswerShape from './AnswerShape.svelte';
  import Confetti from './Confetti.svelte';
  import QuestionImage from './QuestionImage.svelte';
  import PinStage from './PinStage.svelte';
  import { characterFor } from '$lib/canaquiz/gameCharacters';
  import { averageText, scaleBars } from '$lib/canaquiz/scaleView';
  import { sliderBars } from '$lib/canaquiz/sliderView';
  import { getLocale } from '$lib/paraglide/runtime';
  import { cloudWords } from '$lib/canaquiz/wordCloud';
  import ChoiceImage from './ChoiceImage.svelte';
  import BrainstormProjector from './BrainstormProjector.svelte';
  import type { GameState, RankedPlayer } from '$lib/canaquiz/gameTypes';
  import {
    ANSWER_SHAPES,
    barWidthPct,
    countSecondsLeft,
    isHurry,
    podiumColumns,
    podiumHeight,
    rankLabel,
    rankedRows,
    remainingMs,
    ringColor,
    timeFraction,
  } from '$lib/canaquiz/gameView';

  /**
   * THE PROJECTOR (host) SCREEN, drawn exactly as the owner's mock-up of 2026-12-15 (16:9, every size
   * in cqw, a gradient per phase, shapes drifting behind). It draws the game state it is given and decides
   * nothing: the clock is the server's (`remainingMs` reads `closesAt` against `serverNow`), the
   * ring only RENDERS it. docs/wiki/frontend/modules/canaquiz.md, "The game screens".
   */
  interface Props {
    game: GameState;
    quizTitle: string;
    /** `Date.now()` when `game` arrived, to age the server's `serverNow`. */
    fetchedAt: number;
    /** The address players type, shown above the code. */
    joinHost: string;
    /** An SVG of the join QR code (from the `qrcode` library), or empty while it renders. */
    qrSvg?: string;
    /** The host removes a player from the lobby (a tap on their avatar). */
    onRemove?: (playerId: string, name: string) => void;
    /** The host hides or shows a pseudonym (the eye next to a lobby player). */
    onHideName?: (playerId: string, hidden: boolean) => void;
    /** The host hides one typed spelling on the reveal (a tap on it). */
    onHideText?: (text: string) => void;
    /** Skip every animation to its end (tests, screenshots, prefers-reduced-motion). */
    still?: boolean;
  }

  let {
    game,
    quizTitle,
    fetchedAt,
    joinHost,
    qrSvg = '',
    onRemove,
    onHideName,
    onHideText,
    still = false,
  }: Props = $props();

  let tick = $state(Date.now());
  let timer: ReturnType<typeof setInterval> | null = null;
  let reduced = $state(false);
  const calm = $derived(still || reduced);

  onMount(() => {
    reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    timer = setInterval(() => (tick = Date.now()), 100);
  });
  onDestroy(() => {
    if (timer) clearInterval(timer);
  });

  const countLeft = $derived(countSecondsLeft(game, Math.max(0, tick - fetchedAt)));
  const phase = $derived(
    countLeft != null
      ? 'count'
      : game.status === 'question' && game.question?.kind === 'slide'
        ? 'slide'
        : game.status === 'reveal' && game.question?.kind === 'slide'
          ? 'slide'
          : game.status === 'question'
            ? 'question'
            : game.status === 'reveal'
              ? 'reveal'
              : game.status === 'ranking'
                ? 'rank'
                : game.status === 'finished'
                  ? 'podium'
                  : 'lobby'
  );
  const bg = $derived(phase === 'slide' || phase === 'count' ? 'question' : phase);
  const question = $derived(game.question);
  const left = $derived(
    game.status === 'question' ? remainingMs(game, Math.max(0, tick - fetchedAt)) : 0
  );
  const fraction = $derived(timeFraction(left, question?.timeLimitSec ?? 0));
  const seconds = $derived(Math.ceil(left / 1000));
  const players = $derived(game.lobbyPlayers ?? []);
  /** A pseudonym the host hid arrives empty: draw the neutral label instead of a blank. */
  function nameOf(p: { name: string; nameHidden?: true }): string {
    return p.nameHidden || !p.name ? m.canaquiz_game_name_hidden() : p.name;
  }
  const playerCount = $derived(game.playerCount ?? players.length);

  // Floating shapes behind the stage: fixed positions from the mock-up's generator, deterministic.
  const floaters = Array.from({ length: 14 }, (_, i) => {
    const r = (n: number) => ((Math.sin((i + 1) * n) + 1) / 2) % 1;
    return {
      kind: i % 4,
      left: r(12.9898) * 96,
      size: 3 + r(78.233) * 5,
      duration: 14 + r(37.719) * 16,
      delay: -r(4.581) * 30,
    };
  });

  // ---- the leaderboard sequence: gains pop, scores count up, rows overtake ----
  let stage = $state(0);
  let shown = $state<Record<string, number>>({});
  let timers: ReturnType<typeof setTimeout>[] = [];
  let frame = 0;

  const top = $derived(game.ranking?.top ?? []);
  const rows = $derived(rankedRows(top));
  const oldPoints = (p: RankedPlayer): number => p.points - (p.gain ?? 0);
  const startOrder = $derived(
    [...rows].sort((a, b) => oldPoints(b) - oldPoints(a) || rows.indexOf(a) - rows.indexOf(b))
  );
  const maxOld = $derived(Math.max(1, ...rows.map(oldPoints)));
  const maxNew = $derived(Math.max(1, ...rows.map((p) => p.points)));
  const slotOf = (p: RankedPlayer): number =>
    stage >= 2 ? rows.indexOf(p) : startOrder.indexOf(p);

  function clearSequence(): void {
    timers.forEach(clearTimeout);
    timers = [];
    cancelAnimationFrame(frame);
  }

  function countUp(): void {
    const t0 = performance.now();
    const step = (t: number): void => {
      const k = Math.min(1, Math.max(0, (t - t0) / 1000));
      const e = 1 - Math.pow(1 - k, 3);
      shown = Object.fromEntries(
        rows.map((p) => [p.playerId, Math.round(oldPoints(p) + (p.points - oldPoints(p)) * e)])
      );
      if (k < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    // The count-up is decoration: the true number is written whatever the frame rate did.
    timers.push(
      setTimeout(() => (shown = Object.fromEntries(rows.map((p) => [p.playerId, p.points]))), 1100)
    );
  }

  $effect(() => {
    const key = `${game.status}:${game.index}`;
    clearSequence();
    if (game.status !== 'ranking') {
      stage = 0;
      return;
    }
    Log.d('CANAQUIZ', `leaderboard sequence for ${key}`);
    if (calm) {
      stage = 2;
      shown = Object.fromEntries(rows.map((p) => [p.playerId, p.points]));
      return;
    }
    stage = 0;
    shown = Object.fromEntries(rows.map((p) => [p.playerId, oldPoints(p)]));
    timers.push(
      setTimeout(() => {
        stage = 1;
        countUp();
      }, 900),
      setTimeout(() => (stage = 2), 2200)
    );
    return clearSequence;
  });

  const wasIndex = (p: RankedPlayer): number => startOrder.indexOf(p);
  const upBy = (p: RankedPlayer): number => {
    const i = rows.indexOf(p);
    return rows.some((r) => oldPoints(r) > 0) && wasIndex(p) > i ? wasIndex(p) - i : 0;
  };

  const counts = $derived(game.reveal?.counts ?? null);
  const answered = $derived(game.reveal?.answered ?? game.answeredCount ?? 0);
  const correctSet = $derived(
    new Set(
      Array.isArray(game.reveal?.correct) &&
        game.reveal?.kind !== 'typed_answer' &&
        game.reveal?.kind !== 'ordering' &&
        game.reveal?.kind !== 'slider'
        ? (game.reveal?.correct as number[])
        : []
    )
  );
  const acceptedText = $derived(
    game.reveal?.kind === 'typed_answer' && Array.isArray(game.reveal.correct)
      ? (game.reveal.correct as string[]).join(', ')
      : ''
  );
  const isOrdering = $derived(question?.kind === 'ordering');
  const isSlider = $derived(question?.kind === 'slider');
  const isPin = $derived(question?.kind === 'pin' || question?.kind === 'drop_pin');
  const isScale = $derived(question?.kind === 'scale');
  /** Scale reveal: one bar per value, from the lowest. */
  const scaleRows = $derived(
    isScale ? scaleBars(game.reveal?.counts ?? [], question?.min ?? 0) : []
  );
  /** Slider reveal: the answers as bars across the range, the ones inside the margin marked. */
  const sliderRows = $derived(
    isSlider && game.reveal && Array.isArray(game.reveal.correct)
      ? sliderBars(
          game.reveal.counts ?? [],
          question?.min ?? 0,
          question?.max ?? 0,
          (game.reveal.correct as number[])[0],
          game.reveal.margin ?? 0
        )
      : []
  );
  /** Ordering reveal: the items in the RIGHT order, each with how many players put it at its place. */
  const orderedRows = $derived(
    isOrdering && Array.isArray(game.reveal?.correct)
      ? (game.reveal.correct as number[]).map((pos, rank) => ({
          text: question?.items?.[pos] ?? '',
          pos,
          rank,
          count: game.reveal?.counts?.[rank] ?? 0,
        }))
      : []
  );
  const typedList = $derived(game.reveal?.typed ?? []);
  /** Word cloud reveal: each word the players gave, sized by how often (the host hides one with a tap). */
  const cloudList = $derived(cloudWords(typedList));
  const choices = $derived(question?.choices ?? []);
  const podium = $derived(podiumColumns(top));
  const podiumDelay = (place: 1 | 2 | 3): number => (place === 2 ? 900 : place === 1 ? 1700 : 100);
</script>

<div class="proj ph-{bg}" data-phase={phase}>
  <div class="floaters" aria-hidden="true">
    {#each floaters as f, i (i)}
      <svg
        class="fl"
        viewBox="0 0 24 24"
        style="left:{f.left}%;width:{f.size}cqw;height:{f.size}cqw;color:var(--cq-{[
          'a',
          'b',
          'c',
          'd',
        ][f.kind]});animation-duration:{f.duration}s;animation-delay:{f.delay}s"
        fill="currentColor"
      >
        {#if f.kind === 0}
          <polygon points="12,3 22,20 2,20" />
        {:else if f.kind === 1}
          <polygon points="12,2 22,12 12,22 2,12" />
        {:else if f.kind === 2}
          <circle cx="12" cy="12" r="9.5" />
        {:else}
          <polygon
            points="12,2 14.9,8.6 22,9.3 16.6,14 18.2,21 12,17.3 5.8,21 7.4,14 2,9.3 9.1,8.6"
          />
        {/if}
      </svg>
    {/each}
  </div>

  {#if phase === 'lobby'}
    <div class="pv">
      <div class="lobby">
        <div class="qr" role="img" aria-label={m.canaquiz_game_qr_label()}>
          <!-- eslint-disable-next-line svelte/no-at-html-tags -- an SVG generated by the qrcode library from our own URL -->
          {@html qrSvg}
        </div>
        <div>
          <div class="joinline">{m.canaquiz_game_join_at({ url: joinHost })}</div>
          <div class="code">{game.code ?? ''}</div>
        </div>
        <div class="cnt">
          <b>{playerCount}</b>{playerCount > 1
            ? m.canaquiz_game_players_many()
            : m.canaquiz_game_players_one()}
        </div>
      </div>
      <div class="crowd">
        {#each players as p, i (p.playerId)}
          <Button
            variant="bare"
            class="pv-pl"
            title={m.canaquiz_game_kick_title({ name: p.name })}
            onclick={() => {
              Log.d('CANAQUIZ', 'host taps a lobby player to remove them');
              onRemove?.(p.playerId, p.name);
            }}
          >
            <CanaCharacter
              fill
              class="av"
              character={characterFor(game.characters, p.playerId)}
              mood="happy"
            />
            <span style="animation-delay:-{(i * 0.37) % 2.4}s">{nameOf(p)}</span>
          </Button>
          {#if onHideName}
            <Button
              variant="bare"
              class="pv-hide"
              title={p.nameHidden ? m.canaquiz_game_show_name() : m.canaquiz_game_hide_name()}
              onclick={() => {
                Log.d('CANAQUIZ', 'host toggles a pseudonym');
                onHideName(p.playerId, !p.nameHidden);
              }}
            >
              {p.nameHidden ? m.canaquiz_game_show_name() : m.canaquiz_game_hide_name()}
            </Button>
          {/if}
        {/each}
      </div>
      {#if onRemove && players.length > 0}<div class="hint">{m.canaquiz_game_kick_hint()}</div>{/if}
    </div>
  {:else if phase === 'count'}
    <div class="pv">
      <div class="ptop">
        <span>{m.canaquiz_game_header({ title: quizTitle })}</span>
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
      </div>
      <div class="pq nogrow">{question?.prompt ?? ''}</div>
      {#key countLeft}
        <div
          class="big3"
          style="color:var(--cq-{countLeft === 3 ? 'b' : countLeft === 2 ? 'c' : 'a'})"
          data-count={countLeft}
        >
          {countLeft}
        </div>
      {/key}
    </div>
  {:else if phase === 'question' || phase === 'reveal'}
    {const rev = $derived(phase === 'reveal')}
    <div class="pv">
      <div class="ptop">
        <span>{m.canaquiz_game_header({ title: quizTitle })}</span>
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
      </div>
      <div class="mid">
        <div class={['cq-ring', { hurry: !rev && isHurry(left) }]}>
          <svg viewBox="0 0 36 36">
            <circle
              cx="18"
              cy="18"
              r="15.9"
              fill="var(--cq-glass)"
              stroke="rgb(127 127 127 / 0.25)"
              stroke-width="3.4"
            />
            <circle
              cx="18"
              cy="18"
              r="15.9"
              fill="none"
              stroke={ringColor(rev ? 1 : fraction)}
              stroke-width="3.4"
              stroke-linecap="round"
              pathLength="100"
              stroke-dasharray="100"
              style="stroke-dashoffset:{rev
                ? 100
                : 100 - fraction * 100};transition:stroke-dashoffset 0.1s linear,stroke 0.4s"
            />
          </svg>
          <b>{rev ? 0 : seconds}</b>
        </div>
        <div class="pq">{question?.prompt ?? ''}</div>
        {#if rev && isPin && game.reveal?.pins}
          <PinStage
            imageUrl={question?.imageUrl}
            alt={question?.imageAlt}
            area={game.reveal.area ?? null}
            pins={game.reveal.pins}
            large
          />
        {:else}
          <QuestionImage imageUrl={question?.imageUrl} alt={question?.imageAlt} large />
        {/if}
        <div class="cnt">
          <b>{answered}</b>{answered > 1
            ? m.canaquiz_game_answers_count()
            : m.canaquiz_game_answers_count_one()}
        </div>
      </div>
      {#if question?.kind === 'typed_answer'}
        {#if rev}
          {#if typedList.length > 0}
            <div class="typedl">
              {#each typedList as t, i (t.text)}
                <span class={{ good: t.correct }} style="animation-delay:{i * 0.08}s">
                  {#if onHideText}
                    <Button
                      variant="bare"
                      class="pv-text-hide"
                      title={m.canaquiz_game_hide_text()}
                      onclick={() => {
                        Log.d('CANAQUIZ', 'host hides a typed spelling');
                        onHideText(t.text);
                      }}
                    >
                      {t.text} · {t.count}
                    </Button>
                  {:else}
                    {t.text} · {t.count}
                  {/if}
                </span>
              {/each}
            </div>
          {/if}
          {#if acceptedText}
            <div class="hint">{m.canaquiz_game_accepted({ answers: acceptedText })}</div>
          {/if}
        {:else}
          <div class="hint big">{m.canaquiz_game_typed_wait()}</div>
        {/if}
      {:else if question?.kind === 'open_answer'}
        {#if rev}
          {#if typedList.length > 0}
            <div class="typedl openl">
              {#each typedList as t, i (t.text)}
                <span style="animation-delay:{i * 0.08}s">
                  {#if onHideText}
                    <Button
                      variant="bare"
                      class="pv-text-hide"
                      title={m.canaquiz_game_hide_text()}
                      onclick={() => {
                        Log.d('CANAQUIZ', 'host hides an open answer');
                        onHideText(t.text);
                      }}
                    >
                      {t.text}
                    </Button>
                  {:else}
                    {t.text}
                  {/if}
                </span>
              {/each}
            </div>
          {/if}
          <div class="hint">{m.canaquiz_game_hint_open()}</div>
        {:else}
          <div class="hint big">{m.canaquiz_game_open_wait()}</div>
        {/if}
      {:else if question?.kind === 'word_cloud'}
        {#if rev}
          {#if cloudList.length > 0}
            <div class="typedl cloud">
              {#each cloudList as w, i (w.text)}
                <span data-size={w.size} style="animation-delay:{i * 0.05}s;font-size:{w.size}cqw">
                  {#if onHideText}
                    <Button
                      variant="bare"
                      class="pv-text-hide"
                      title={m.canaquiz_game_hide_text()}
                      onclick={() => {
                        Log.d('CANAQUIZ', 'host hides a word of the cloud');
                        onHideText(w.text);
                      }}
                    >
                      {w.text}
                    </Button>
                  {:else}
                    {w.text}
                  {/if}
                </span>
              {/each}
            </div>
          {/if}
          <div class="hint">{m.canaquiz_game_hint_cloud()}</div>
        {:else}
          <div class="hint big">{m.canaquiz_game_cloud_wait()}</div>
        {/if}
      {:else if question?.kind === 'brainstorm'}
        <BrainstormProjector {game} reveal={rev} />
      {:else if isScale}
        {#if rev}
          <div class="sliderbars scalebars">
            {#each scaleRows as bar (bar.value)}
              <i style="height:{Math.max(bar.pct, 4)}%" title={String(bar.count)}>
                <b>{bar.count}</b>
              </i>
            {/each}
          </div>
          <div class="scalevals">
            {#each scaleRows as bar (bar.value)}<span>{bar.value}</span>{/each}
          </div>
          <div class="scaleends">
            <span>{question?.minLabel ?? ''}</span><span>{question?.maxLabel ?? ''}</span>
          </div>
          {#if game.reveal?.average !== undefined}
            <div class="hint big">
              {m.canaquiz_game_scale_average({
                average: averageText(game.reveal.average, getLocale()),
              })}
            </div>
          {/if}
          {#if game.reveal?.nps}
            <div class="hint">
              {m.canaquiz_game_nps_score({ score: game.reveal.nps.score })}
              · {m.canaquiz_game_nps_groups(game.reveal.nps)}
            </div>
          {/if}
        {:else}
          <div class="hint big">
            {m.canaquiz_game_scale_wait({ min: question?.min ?? 0, max: question?.max ?? 0 })}
          </div>
        {/if}
      {:else if isPin}
        {#if rev}
          <div class="hint big">
            {#if question?.kind === 'pin'}
              {m.canaquiz_pin_reveal({
                inside: game.reveal?.counts?.[0] ?? 0,
                outside: game.reveal?.counts?.[1] ?? 0,
              })}
            {:else}
              {#if (game.reveal?.pins?.length ?? 0) === 1}
                {m.canaquiz_pin_reveal_drop_one()}
              {:else}
                {m.canaquiz_pin_reveal_drop({ count: game.reveal?.pins?.length ?? 0 })}
              {/if}
            {/if}
          </div>
        {:else}
          <div class="hint big">
            {question?.kind === 'pin' ? m.canaquiz_pin_wait() : m.canaquiz_pin_wait_drop()}
          </div>
        {/if}
      {:else if isSlider}
        {#if rev}
          <div class="hint big">
            {m.canaquiz_game_slider_right({
              value: (game.reveal?.correct as number[] | undefined)?.[0] ?? 0,
              margin: game.reveal?.margin ?? 0,
            })}
          </div>
          <div class="sliderbars">
            {#each sliderRows as bar, i (i)}
              <i
                class={{ good: bar.good }}
                style="height:{Math.max(bar.pct, 4)}%"
                title={String(bar.count)}
              ></i>
            {/each}
          </div>
        {:else}
          <div class="hint big">
            {m.canaquiz_game_slider_wait({ min: question?.min ?? 0, max: question?.max ?? 0 })}
          </div>
        {/if}
      {:else if isOrdering}
        {#if rev}
          <div class="hint">{m.canaquiz_game_right_order()}</div>
          <ol class="orderl">
            {#each orderedRows as row (row.rank)}
              <li class="good" style="animation-delay:{row.rank * 0.08}s">
                <AnswerShape index={row.pos} />
                <span>{row.text}</span>
                <span class="nb"><Check size={22} strokeWidth={3} />{row.count}</span>
              </li>
            {/each}
          </ol>
        {:else}
          <div class="grid">
            {#each question?.items ?? [] as item, i (i)}
              <div class="pt k{i % ANSWER_SHAPES.length}">
                <AnswerShape index={i} />
                <span>{item}</span>
              </div>
            {/each}
          </div>
          <div class="hint">{m.canaquiz_game_order_wait()}</div>
        {/if}
      {:else}
        <div class="grid">
          {#each choices as choice, i (i)}
            {const correct = $derived(correctSet.has(i))}
            <div
              class={[
                'pt',
                `k${i % ANSWER_SHAPES.length}`,
                {
                  good: rev && question?.kind !== 'poll' && correct,
                  dim: rev && question?.kind !== 'poll' && !correct,
                },
              ]}
            >
              {#if rev}
                <span
                  class="fill"
                  style="width:{answered > 0 && counts ? ((counts[i] ?? 0) / answered) * 100 : 0}%"
                ></span>
              {/if}
              <AnswerShape index={i} />
              <ChoiceImage imageUrl={question?.choiceImages?.[i]} alt={choice} large />
              <span>{choice}</span>
              {#if rev}
                <span class="nb">
                  {#if question?.kind !== 'poll' && correctSet.has(i)}
                    <Check size={22} strokeWidth={3} />
                  {/if}
                  {counts?.[i] ?? 0}
                </span>
              {/if}
            </div>
          {/each}
        </div>
        {#if rev && question?.kind === 'poll'}
          <div class="hint">{m.canaquiz_game_hint_poll()}</div>
        {/if}
      {/if}
    </div>
  {:else if phase === 'slide'}
    <div class="pv slide">
      <div class="ptop">
        <span>{m.canaquiz_game_header({ title: quizTitle })}</span>
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
      </div>
      <div class="slidebody">
        <div class="slideshapes">
          {#each [0, 1, 2, 3] as i (i)}
            <span style="color:var(--cq-{['a', 'b', 'c', 'd'][i]});animation-delay:{i * 0.15}s">
              <AnswerShape index={i} />
            </span>
          {/each}
        </div>
        <h2>{question?.prompt ?? ''}</h2>
        <QuestionImage imageUrl={question?.imageUrl} alt={question?.imageAlt} large />
        <p>{question?.body ?? ''}</p>
      </div>
    </div>
  {:else if phase === 'rank'}
    <div class="pv">
      <div class="ptop">
        <span>{m.canaquiz_game_header({ title: quizTitle })}</span>
        <span>{m.canaquiz_game_question_of({ n: game.index + 1, total: game.questionCount })}</span>
      </div>
      <h2 class="rtitle">{m.canaquiz_game_rank_title()}</h2>
      <div class="lb" style="height:{rows.length * 7.8}cqw">
        {#each rows as p (p.playerId)}
          {const slot = $derived(slotOf(p))}
          <div
            class={['lr', { me: game.me?.playerId === p.playerId }]}
            style="transform:translateY({slot * 7.8}cqw);width:{stage >= 1
              ? barWidthPct(p.points, maxNew)
              : barWidthPct(oldPoints(p), maxOld)}%;background:{[
              'var(--cq-b)',
              'var(--cq-c)',
              'var(--cq-a)',
              'var(--cq-blue)',
              'var(--cq-pink)',
            ][slot % 5]}"
          >
            <span class="rk">{slot + 1}</span>
            <CanaCharacter
              fill
              class="av"
              character={characterFor(game.characters, p.playerId)}
              mood={slot === 0 ? 'joy' : 'happy'}
            />
            <span>{nameOf(p)}</span>
            {#if stage >= 2 && upBy(p) > 0}<span class="up">▲ {upBy(p)}</span>{/if}
            {#if p.streak >= 2}
              <span class="up">
                {m.canaquiz_game_row_streak({ n: p.streak })}
              </span>
            {/if}
            <span class="gain" style="animation-delay:{0.3 + slot * 0.12}s">+{p.gain ?? 0}</span>
            {#if stage >= 2 && slot > 0}
              <span class="up">
                {m.canaquiz_game_row_gap({
                  gap: rows[slot - 1].points - p.points,
                  rank: rankLabel(slot),
                })}
              </span>
            {/if}
            <span class="sc">{shown[p.playerId] ?? p.points}</span>
          </div>
        {/each}
      </div>
    </div>
  {:else}
    <div class="pv">
      <h2 class="rtitle big">{m.canaquiz_game_podium_title()}</h2>
      <div class="pod">
        {#each podium as { player, place } (player.playerId)}
          <div class="step p{place}">
            <CanaCharacter
              fill
              class="av"
              character={characterFor(game.characters, player.playerId)}
              mood={place === 1 ? 'joy' : 'happy'}
            />
            <span class="who">{nameOf(player)}</span>
            <span class="who sub">{m.canaquiz_game_pts({ n: player.points })}</span>
            <div
              class="blk"
              style="height:{podiumHeight(place)}cqw;animation-delay:{podiumDelay(place)}ms"
            >
              {place}
            </div>
          </div>
        {/each}
      </div>
      {#if !calm}<Confetti count={90} seed={game.index + 11} />{/if}
    </div>
  {/if}
</div>

<style>
  .proj {
    --p1: var(--cq-lobby-1);
    --p2: var(--cq-lobby-2);
    container-type: inline-size;
    aspect-ratio: 16 / 9;
    background: linear-gradient(135deg, var(--p1), var(--p2));
    color: var(--cq-ink);
    border-radius: 0.75rem;
    overflow: hidden;
    position: relative;
    box-shadow: 0 1.5rem 3rem var(--cq-shadow);
    font-family: var(--font-display), sans-serif;
    transition: background 0.8s;
    width: 100%;
  }
  .ph-question {
    --p1: var(--cq-question-1);
    --p2: var(--cq-question-2);
  }
  .ph-reveal {
    --p1: var(--cq-reveal-1);
    --p2: var(--cq-reveal-2);
  }
  .ph-rank {
    --p1: var(--cq-rank-1);
    --p2: var(--cq-rank-2);
  }
  .ph-podium {
    --p1: var(--cq-podium-1);
    --p2: var(--cq-podium-2);
  }
  .floaters {
    position: absolute;
    inset: 0;
    pointer-events: none;
    overflow: hidden;
  }
  .fl {
    position: absolute;
    opacity: 0.22;
    animation: cq-drift linear infinite;
  }
  @keyframes cq-drift {
    from {
      transform: translateY(60cqw) rotate(0);
    }
    to {
      transform: translateY(-20cqw) rotate(360deg);
    }
  }
  .pv {
    position: absolute;
    inset: 0;
    padding: 3.6cqw 4.5cqw;
    display: flex;
    flex-direction: column;
    gap: 1.8cqw;
  }
  .ptop {
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 1.9cqw;
    font-weight: 600;
    opacity: 0.85;
  }
  .pq {
    font-size: 3.5cqw;
    line-height: 1.15;
    font-weight: 700;
    text-align: center;
    text-wrap: balance;
    margin: 0;
    background: var(--cq-glass);
    border-radius: 1.4cqw;
    padding: 1.6cqw 2cqw;
    box-shadow: 0 0.4cqw 0 rgb(0 0 0 / 0.08);
    flex: 1;
  }
  .grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    grid-auto-rows: 1fr;
    gap: 1.4cqw;
    flex: 1;
    max-height: 26cqw;
  }
  .pt {
    position: relative;
    overflow: hidden;
    display: flex;
    align-items: center;
    gap: 1.6cqw;
    border-radius: 1.4cqw;
    padding: 1.4cqw 2cqw;
    font-size: 2.5cqw;
    font-weight: 700;
    color: var(--cq-white);
    box-shadow: 0 0.5cqw 0 rgb(0 0 0 / 0.18);
    transition:
      opacity 0.4s,
      transform 0.4s,
      filter 0.4s;
    animation: cq-tile-in 0.5s cubic-bezier(0.2, 1.4, 0.4, 1) both;
  }
  .pt:nth-child(2) {
    animation-delay: 0.08s;
  }
  .pt:nth-child(3) {
    animation-delay: 0.16s;
  }
  .pt:nth-child(4) {
    animation-delay: 0.24s;
  }
  @keyframes cq-tile-in {
    from {
      transform: scale(0.6) translateY(3cqw);
      opacity: 0;
    }
  }
  .pt.k3 {
    color: var(--cq-on-accent);
  }
  .pt :global(svg.sh) {
    flex: none;
    width: 4.2cqw;
    height: 4.2cqw;
  }
  .k0 {
    background: var(--cq-a);
  }
  .k1 {
    background: var(--cq-b);
  }
  .k2 {
    background: var(--cq-c);
  }
  .k3 {
    background: var(--cq-d);
  }
  .pt.dim {
    opacity: 0.28;
    filter: saturate(0.4);
  }
  .pt.good {
    animation: cq-good 0.7s cubic-bezier(0.2, 1.6, 0.4, 1) both;
    box-shadow:
      0 0 0 0.5cqw var(--cq-white),
      0 0.8cqw 2cqw rgb(0 0 0 / 0.25);
  }
  @keyframes cq-good {
    0% {
      transform: scale(1);
    }
    40% {
      transform: scale(1.07);
    }
    100% {
      transform: scale(1.03);
    }
  }
  .pt .fill {
    position: absolute;
    inset: 0 auto 0 0;
    background: rgb(255 255 255 / 0.28);
    transition: width 1s cubic-bezier(0.2, 0.8, 0.2, 1);
  }
  .pt > * {
    position: relative;
  }
  .pt .fill {
    position: absolute;
  }
  .pt .nb {
    margin-inline-start: auto;
    font-size: 2.4cqw;
    display: flex;
    align-items: center;
    gap: 0.8cqw;
  }
  .nogrow {
    flex: none;
  }
  .big3 {
    font-size: 24cqw;
    font-weight: 700;
    margin: auto;
    line-height: 1;
    animation: cq-pop 0.9s ease-out both;
    -webkit-text-stroke: 0.4cqw rgb(0 0 0 / 0.12);
  }
  .sliderbars {
    display: flex;
    align-items: flex-end;
    gap: 1cqw;
    height: 22cqw;
    padding: 0 2cqw;
  }
  .sliderbars i {
    flex: 1;
    border-radius: 1cqw 1cqw 0 0;
    background: var(--cq-white);
    opacity: 0.5;
  }
  .sliderbars i.good {
    background: var(--cq-ok);
    opacity: 1;
  }
  .scalebars {
    padding-top: 4cqw;
  }
  .scalebars i {
    position: relative;
    background: var(--cq-white);
    opacity: 0.85;
  }
  .scalebars i b {
    position: absolute;
    top: -3cqw;
    left: 0;
    right: 0;
    text-align: center;
    font-size: 2cqw;
    color: var(--cq-white);
  }
  .scalevals,
  .scaleends {
    display: flex;
    gap: 1cqw;
    padding: 0 2cqw;
    font-size: 2cqw;
    font-weight: 700;
  }
  .scalevals span {
    flex: 1;
    text-align: center;
  }
  .scaleends {
    justify-content: space-between;
    opacity: 0.85;
  }
  .typedl {
    display: flex;
    flex-wrap: wrap;
    gap: 1.2cqw;
    justify-content: center;
  }
  .typedl span {
    background: var(--cq-glass);
    border-radius: 999px;
    padding: 0.8cqw 2cqw;
    font-size: 2.3cqw;
    font-weight: 700;
    animation: cq-join 0.5s both;
  }
  /* The sizes and these paddings and gaps are what `cloudHeight` (wordCloud.ts) estimates: keep them equal. */
  .typedl.cloud {
    align-items: center;
    gap: 1cqw 1.4cqw;
  }
  .typedl.cloud span {
    line-height: 1.1;
    padding: 0.3em 0.8em;
  }
  /* An open answer is a sentence, not a pill: a card per answer, two to a row, wrapped. */
  .typedl.openl {
    align-items: stretch;
  }
  .typedl.openl span {
    flex: 1 1 40%;
    max-width: 46%;
    border-radius: 2cqw;
    padding: 1cqw 1.6cqw;
    font-size: 1.9cqw;
    font-weight: 600;
    line-height: 1.25;
    overflow-wrap: anywhere;
    text-align: start;
  }
  .typedl :global(.pv-text-hide) {
    cursor: pointer;
    font: inherit;
  }
  .orderl {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    flex-direction: column;
    gap: 1.2cqw;
    counter-reset: rank;
  }
  .orderl li {
    display: flex;
    align-items: center;
    gap: 1.6cqw;
    padding: 1.2cqw 2.4cqw;
    border-radius: 2cqw;
    background: var(--cq-ok);
    color: var(--cq-white);
    font-size: 2.8cqw;
    font-weight: 700;
    animation: cq-join 0.5s both;
  }
  .orderl li::before {
    counter-increment: rank;
    content: counter(rank);
    min-width: 3cqw;
    text-align: center;
  }
  .orderl li > span:nth-of-type(1) {
    flex: 1;
  }
  .typedl span.good {
    background: var(--cq-ok);
    color: var(--cq-white);
  }
  .mid {
    display: flex;
    align-items: center;
    gap: 2.4cqw;
  }
  /* NOT `.ring`: Tailwind 4 has a `ring` utility (a 1px box-shadow) that drew a frame round the timer. */
  .cq-ring {
    width: 10cqw;
    height: 10cqw;
    position: relative;
    flex: none;
  }
  .cq-ring svg {
    width: 100%;
    height: 100%;
    transform: rotate(-90deg);
  }
  .cq-ring b {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    font-size: 3.6cqw;
  }
  .cq-ring.hurry {
    animation: cq-hurry 0.5s ease-in-out infinite alternate;
  }
  @keyframes cq-hurry {
    to {
      transform: scale(1.1);
    }
  }
  .cnt {
    text-align: center;
    font-size: 1.8cqw;
    font-weight: 600;
    flex: none;
    width: 10cqw;
  }
  .cnt b {
    display: block;
    font-size: 4.4cqw;
    line-height: 1;
  }
  .lobby {
    display: grid;
    grid-template-columns: auto 1fr auto;
    gap: 3cqw;
    align-items: center;
  }
  .joinline {
    font-size: 2cqw;
    font-weight: 600;
  }
  .code {
    font-size: 7.4cqw;
    font-weight: 700;
    letter-spacing: 0.05em;
    line-height: 1;
    background: linear-gradient(90deg, var(--cq-a), var(--cq-b), var(--cq-c));
    -webkit-background-clip: text;
    background-clip: text;
    color: transparent;
  }
  :global(.pv-hide) {
    font-size: 1.6cqw;
    opacity: 0.7;
    cursor: pointer;
  }
  .qr {
    width: 16cqw;
    background: var(--cq-white);
    border-radius: 1.2cqw;
    padding: 1cqw;
    box-shadow: 0 0.5cqw 0 rgb(0 0 0 / 0.12);
  }
  .qr :global(svg) {
    display: block;
    width: 100%;
    height: auto;
  }
  .crowd {
    display: flex;
    flex-wrap: wrap;
    gap: 1.2cqw 1.6cqw;
    align-content: flex-start;
    justify-content: center;
    flex: 1;
    overflow: hidden;
    padding-top: 1cqw;
  }
  :global(.pv-pl) {
    cursor: pointer;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.2cqw;
    animation: cq-join 0.55s cubic-bezier(0.2, 1.5, 0.4, 1) both;
  }
  :global(.pv-pl) :global(.av) {
    width: 8cqw;
    height: 9.5cqw;
    animation: cq-bob 2.4s ease-in-out infinite;
  }
  :global(.pv-pl) span {
    font-size: 1.6cqw;
    font-weight: 700;
    background: var(--cq-glass);
    border-radius: 999px;
    padding: 0.2cqw 1.2cqw;
    white-space: nowrap;
    max-width: 11cqw;
    overflow: hidden;
  }
  @keyframes cq-join {
    from {
      transform: translateY(-6cqw) scale(0.3);
      opacity: 0;
    }
  }
  @keyframes cq-bob {
    50% {
      transform: translateY(-0.6cqw) rotate(2deg);
    }
  }
  .rtitle {
    text-align: center;
    font-size: 3.6cqw;
    font-weight: 600;
    margin: 0;
  }
  .rtitle.big {
    font-size: 4cqw;
  }
  .lb {
    position: relative;
    width: min(80cqw, 100%);
    align-self: center;
  }
  .lr {
    position: absolute;
    left: 0;
    top: 0;
    height: 6.8cqw;
    transition:
      width 1s cubic-bezier(0.2, 0.8, 0.2, 1),
      transform 0.9s cubic-bezier(0.2, 1.2, 0.3, 1);
    min-width: 46cqw;
    display: flex;
    align-items: center;
    gap: 1.4cqw;
    border-radius: 1.4cqw;
    padding: 0.6cqw 2cqw 0.6cqw 0.8cqw;
    font-size: 2.4cqw;
    font-weight: 700;
    color: var(--cq-white);
    box-shadow: 0 0.4cqw 0 rgb(0 0 0 / 0.15);
  }
  .lr :global(.av) {
    width: 5cqw;
    height: 5.6cqw;
    flex: none;
  }
  .lr .rk {
    width: 3cqw;
    text-align: center;
  }
  .lr .sc {
    margin-inline-start: auto;
    font-variant-numeric: tabular-nums;
  }
  .lr .gain {
    font-size: 1.7cqw;
    opacity: 0.9;
    min-width: 7cqw;
    text-align: end;
    animation: cq-pop 0.5s both;
  }
  .lr .up {
    font-size: 1.5cqw;
    background: rgb(255 255 255 / 0.3);
    border-radius: 999px;
    padding: 0 0.8cqw;
    white-space: nowrap;
    flex: none;
  }
  .lr.me {
    outline: 0.4cqw solid var(--cq-d);
    outline-offset: 0.2cqw;
  }
  @keyframes cq-pop {
    0% {
      transform: scale(0.3) rotate(-12deg);
      opacity: 0;
    }
    35% {
      transform: scale(1.12) rotate(3deg);
      opacity: 1;
    }
    100% {
      transform: scale(1);
      opacity: 0.95;
    }
  }
  .pod {
    display: flex;
    align-items: flex-end;
    justify-content: center;
    gap: 1.4cqw;
    margin: auto -4.5cqw -3.6cqw;
    flex: 1;
  }
  .step {
    width: 19cqw;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 0.4cqw;
    font-size: 2.2cqw;
    font-weight: 700;
  }
  .step :global(.av) {
    width: 10cqw;
    height: 11.5cqw;
    animation: cq-land 0.7s cubic-bezier(0.2, 1.5, 0.4, 1) both;
  }
  .step.p1 :global(.av) {
    width: 12.5cqw;
    height: 14.5cqw;
  }
  .blk {
    width: 100%;
    border-radius: 1.4cqw 1.4cqw 0 0;
    display: grid;
    place-items: start center;
    padding-top: 1cqw;
    font-size: 5.4cqw;
    font-weight: 700;
    color: var(--cq-white);
    transform-origin: bottom;
    animation: cq-rise 0.8s cubic-bezier(0.2, 0.9, 0.3, 1.25) both;
    box-shadow: inset 0 1cqw 0 rgb(255 255 255 / 0.25);
  }
  .step.p1 .blk {
    background: linear-gradient(var(--cq-gold-1), var(--cq-gold-2));
    color: var(--cq-on-accent);
  }
  .step.p2 .blk {
    background: linear-gradient(var(--cq-silver-1), var(--cq-silver-2));
  }
  .step.p3 .blk {
    background: linear-gradient(var(--cq-bronze-1), var(--cq-bronze-2));
  }
  .who {
    animation: cq-land 0.5s both;
    font-size: 2cqw;
  }
  .who.sub {
    font-size: 1.7cqw;
    opacity: 0.85;
  }
  @keyframes cq-rise {
    from {
      transform: scaleY(0);
    }
  }
  @keyframes cq-land {
    from {
      opacity: 0;
      transform: translateY(-10cqw) scale(0.6);
    }
  }
  .slide h2 {
    font-size: 5.4cqw;
    text-align: center;
    margin: 0;
    font-weight: 600;
  }
  .slide p {
    font-size: 2.6cqw;
    text-align: center;
    margin: 0;
  }
  .slidebody {
    margin: auto;
    display: flex;
    flex-direction: column;
    gap: 2cqw;
    align-items: center;
  }
  .slideshapes {
    display: flex;
    gap: 1cqw;
  }
  .slideshapes span {
    display: block;
    width: 5cqw;
    animation: cq-bob 1.6s ease-in-out infinite;
  }
  .slideshapes :global(svg) {
    width: 5cqw;
    height: 5cqw;
  }
  .hint {
    font-size: 1.7cqw;
    opacity: 0.75;
    text-align: center;
    font-weight: 600;
  }
  .hint.big {
    font-size: 2.6cqw;
    margin: auto;
  }
  @media (prefers-reduced-motion: reduce) {
    * {
      animation: none !important;
      transition: none !important;
    }
  }
</style>
