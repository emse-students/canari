<script lang="ts">
  import { goto } from '$app/navigation';
  import { resolve } from '$app/paths';
  import { ArrowDown, ArrowUp, Plus, Trash2 } from '@lucide/svelte';
  import { m } from '$lib/paraglide/messages';
  import Button from '$lib/components/ui/Button.svelte';
  import Card from '$lib/components/ui/Card.svelte';
  import Input from '$lib/components/ui/Input.svelte';
  import Select from '$lib/components/ui/Select.svelte';
  import Textarea from '$lib/components/ui/Textarea.svelte';
  import Toggle from '$lib/components/ui/Toggle.svelte';
  import QuestionImageField from './QuestionImageField.svelte';
  import PinAreaEditor from './PinAreaEditor.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import { createQuiz, updateQuiz, type QuizDetail } from '$lib/canaquiz/api';
  import {
    blankQuestion,
    changeKind,
    moveItem,
    withImage,
    type QuestionDraft,
  } from '$lib/canaquiz/draft';
  import {
    DEFAULT_TIME_LIMIT_SEC,
    KINDS,
    UNSCORED_KINDS,
    MAX_ACCEPTED_ANSWERS,
    MAX_CHOICES,
    MAX_ORDER_ITEMS,
    MAX_QUESTIONS,
    MIN_CHOICES,
    MIN_ORDER_ITEMS,
    type QuestionKind,
  } from '$lib/canaquiz/limits';
  import { REASON_MESSAGES, saveFailureMessage } from '$lib/canaquiz/reasons';
  import { questionReason } from '$lib/canaquiz/validate';

  /**
   * The quiz editor, for a new quiz (no `quiz`) or an edit. The save is checked here with the SAME
   * rules the server applies (`questionReason`), so a problem is shown on its question before any
   * round trip; the server still decides, and its refusal is worded by `saveFailureMessage`.
   */
  interface Props {
    quiz?: QuizDetail;
    /** The associations the caller may create a quiz for (MANAGE_FORMS); only offered on create. */
    associations?: { id: string; name: string }[];
  }

  let { quiz, associations = [] }: Props = $props();

  // The editor owns its draft: it starts from the prop once and is never re-synced from it.
  /* svelte-ignore state_referenced_locally */
  let title = $state(quiz?.title ?? '');
  /* svelte-ignore state_referenced_locally */
  let description = $state(quiz?.description ?? '');
  /* svelte-ignore state_referenced_locally */
  let defaultTime = $state(quiz?.defaultTimeLimitSec ?? DEFAULT_TIME_LIMIT_SEC);
  /* svelte-ignore state_referenced_locally */
  let questions = $state<QuestionDraft[]>(quiz?.questions ?? []);
  let associationId = $state('');
  let saving = $state(false);
  /** Image uploads in flight: a save waits for them, so it never stores a picture still on its way. */
  let uploadsBusy = $state(0);
  let problem = $state<string | null>(null);

  type Answer = { text: string; correct?: boolean; imageUrl?: string };

  const kindOptions = KINDS.map((k) => ({ value: k, label: kindLabel(k) }));

  function kindLabel(k: QuestionKind): string {
    switch (k) {
      case 'multiple_choice':
        return m.canaquiz_kind_multiple_choice();
      case 'true_false':
        return m.canaquiz_kind_true_false();
      case 'typed_answer':
        return m.canaquiz_kind_typed_answer();
      case 'ordering':
        return m.canaquiz_kind_ordering();
      case 'slider':
        return m.canaquiz_kind_slider();
      case 'poll':
        return m.canaquiz_kind_poll();
      case 'word_cloud':
        return m.canaquiz_kind_word_cloud();
      case 'open_answer':
        return m.canaquiz_kind_open_answer();
      case 'scale':
        return m.canaquiz_kind_scale();
      case 'pin':
        return m.canaquiz_kind_pin();
      case 'drop_pin':
        return m.canaquiz_kind_drop_pin();
      case 'brainstorm':
        return m.canaquiz_kind_brainstorm();
      case 'slide':
        return m.canaquiz_kind_slide();
    }
  }

  function answersOf(q: QuestionDraft): Answer[] {
    return (q.config.answers as Answer[] | undefined) ?? [];
  }

  function setAnswers(q: QuestionDraft, answers: Answer[]) {
    q.config = { ...q.config, answers };
  }

  function addQuestion() {
    if (questions.length >= MAX_QUESTIONS) return;
    questions.push(blankQuestion('multiple_choice'));
  }

  function removeQuestion(i: number) {
    questions.splice(i, 1);
  }

  function move(i: number, to: number) {
    questions = moveItem(questions, i, to);
  }

  function onKind(i: number, kind: string) {
    questions[i] = changeKind(questions[i], kind as QuestionKind);
  }

  function addAnswer(q: QuestionDraft) {
    const list = answersOf(q);
    if (list.length >= MAX_CHOICES) return;
    setAnswers(q, [...list, q.kind === 'poll' ? { text: '' } : { text: '', correct: false }]);
  }

  function removeAnswer(q: QuestionDraft, j: number) {
    const list = answersOf(q);
    if (list.length <= MIN_CHOICES) return;
    setAnswers(
      q,
      list.filter((_, k) => k !== j)
    );
  }

  /** Sets (non-empty URL) or removes (empty) the one picture of answer `j`; its text stays its alternative. */
  function setAnswerImage(q: QuestionDraft, j: number, imageUrl: string) {
    setAnswers(
      q,
      answersOf(q).map((a, k) => {
        if (k !== j) return a;
        const { imageUrl: _old, ...rest } = a;
        return imageUrl ? { ...rest, imageUrl } : rest;
      })
    );
  }

  /** Ticks an answer; without "several answers" ticking one clears the others. */
  function setCorrect(q: QuestionDraft, j: number, on: boolean) {
    const multi = q.config.multi === true;
    setAnswers(
      q,
      answersOf(q).map((a, k) => ({
        ...a,
        correct: k === j ? on : multi ? a.correct : false,
      }))
    );
  }

  /** A slider bound from its text field: a blank or non-numeric entry stays NaN so the validator names it. */
  function setSliderField(
    q: QuestionDraft,
    key: 'min' | 'max' | 'correct' | 'margin',
    raw: string
  ) {
    q.config = { ...q.config, [key]: raw.trim() === '' ? Number.NaN : Number(raw) };
  }

  /** A scale's labels and bounds; the net promoter variant pins the bounds to 0 and 10. */
  function setScale(q: QuestionDraft, patch: Record<string, unknown>) {
    const next = { ...q.config, ...patch };
    q.config = next.nps === true ? { ...next, min: 0, max: 10 } : next;
  }

  function itemsOf(q: QuestionDraft): string[] {
    return (q.config.items as string[] | undefined) ?? [];
  }

  function setItems(q: QuestionDraft, items: string[]) {
    q.config = { ...q.config, items };
  }

  function acceptedOf(q: QuestionDraft): string[] {
    return (q.config.accepted as string[] | undefined) ?? [];
  }

  function setAccepted(q: QuestionDraft, accepted: string[]) {
    q.config = { ...q.config, accepted };
  }

  /** The first problem of the draft as a sentence, or null. */
  function firstProblem(): string | null {
    for (let i = 0; i < questions.length; i++) {
      const reason = questionReason(questions[i]);
      if (reason) {
        return m.canaquiz_problem({ n: i + 1, reason: REASON_MESSAGES[reason]() });
      }
    }
    return null;
  }

  async function save() {
    Log.d('CANAQUIZ', `save requested: ${questions.length} questions`);
    if (uploadsBusy > 0) {
      Log.w('CANAQUIZ', 'save held: an image is still uploading');
      return;
    }
    problem = firstProblem();
    if (problem) {
      Log.w('CANAQUIZ', 'save stopped by a client-side problem');
      return;
    }
    saving = true;
    try {
      const body = {
        title: title.trim(),
        description: description.trim() || null,
        defaultTimeLimitSec: Number(defaultTime),
        questions,
      };
      if (quiz) {
        await updateQuiz(quiz.id, { ...body, revision: quiz.revision });
      } else {
        await createQuiz(associationId ? { ...body, associationId } : body);
      }
      showToast(m.canaquiz_saved(), 'info');
      await goto(resolve('/canaquiz'));
    } catch (err) {
      Log.w('CANAQUIZ', `save refused: ${String(err)}`);
      problem = saveFailureMessage(err);
    } finally {
      saving = false;
    }
  }
</script>

<div class="flex flex-col gap-4">
  <Card>
    <div class="flex flex-col gap-3">
      <Input
        bind:value={title}
        label={m.canaquiz_field_title()}
        placeholder={m.canaquiz_field_title_placeholder()}
      />
      <Textarea bind:value={description} label={m.canaquiz_field_description()} rows={2} />
      <Input type="number" bind:value={defaultTime} label={m.canaquiz_field_default_time()} />
      <p class="text-text-muted -mt-2 text-sm">{m.canaquiz_field_default_time_hint()}</p>
      {#if !quiz && associations.length > 0}
        <Select
          value={associationId}
          onValueChange={(v: string) => (associationId = v)}
          label={m.canaquiz_field_association()}
          options={[
            { value: '', label: m.canaquiz_personal_badge() },
            ...associations.map((a) => ({ value: a.id, label: a.name })),
          ]}
        />
      {/if}
    </div>
  </Card>

  <h2 class="text-lg font-semibold">{m.canaquiz_questions_heading()}</h2>

  {#each questions as q, i (i)}
    <Card title={m.canaquiz_question_number({ n: i + 1 })}>
      <div class="flex flex-col gap-3">
        <div class="flex flex-wrap items-center gap-2">
          <Button
            variant="ghost"
            icon
            size="compact"
            aria-label={m.canaquiz_move_up({ n: i + 1 })}
            disabled={i === 0}
            onclick={() => move(i, i - 1)}
          >
            <ArrowUp size={16} />
          </Button>
          <Button
            variant="ghost"
            icon
            size="compact"
            aria-label={m.canaquiz_move_down({ n: i + 1 })}
            disabled={i === questions.length - 1}
            onclick={() => move(i, i + 1)}
          >
            <ArrowDown size={16} />
          </Button>
          <Button
            variant="danger-outline"
            icon
            size="compact"
            aria-label={m.canaquiz_remove_question({ n: i + 1 })}
            onclick={() => removeQuestion(i)}
          >
            <Trash2 size={16} />
          </Button>
        </div>

        <Select
          value={q.kind}
          onValueChange={(v: string) => onKind(i, v)}
          label={m.canaquiz_kind_label()}
          options={kindOptions}
        />

        {#if q.kind === 'slide'}
          <Input bind:value={q.prompt} label={m.canaquiz_field_slide_title()} />
          <Textarea
            value={String(q.config.body ?? '')}
            oninput={(e: Event) =>
              (q.config = { ...q.config, body: (e.currentTarget as HTMLTextAreaElement).value })
            }
            label={m.canaquiz_field_slide_body()}
            rows={3}
          />
        {:else}
          <Input bind:value={q.prompt} label={m.canaquiz_field_prompt()} />
        {/if}

        {#if q.kind === 'multiple_choice' || q.kind === 'poll'}
          <Toggle
            checked={q.config.multi === true}
            onchange={(on: boolean) => (q.config = { ...q.config, multi: on })}
            label={m.canaquiz_multi_toggle()}
            hint={m.canaquiz_multi_hint()}
          />
          {#each answersOf(q) as a, j (j)}
            <div class="flex flex-col gap-2">
              <div class="flex items-center gap-2">
                {#if q.kind === 'multiple_choice'}
                  <input
                    type="checkbox"
                    checked={a.correct === true}
                    aria-label={m.canaquiz_answer_correct({ n: j + 1 })}
                    onchange={(e) => setCorrect(q, j, e.currentTarget.checked)}
                  />
                {/if}
                <Input
                  bind:value={a.text}
                  placeholder={m.canaquiz_answer_placeholder({ n: j + 1 })}
                />
                <Button
                  variant="ghost"
                  icon
                  size="compact"
                  aria-label={m.canaquiz_answer_remove({ n: j + 1 })}
                  disabled={answersOf(q).length <= MIN_CHOICES}
                  onclick={() => removeAnswer(q, j)}
                >
                  <Trash2 size={16} />
                </Button>
              </div>
              <QuestionImageField
                quizId={quiz?.id ?? null}
                imageUrl={a.imageUrl ?? ''}
                withAlt={false}
                compact
                previewAlt={a.text}
                onChange={(url) => setAnswerImage(q, j, url)}
                onBusyChange={(busy) => (uploadsBusy += busy ? 1 : -1)}
              />
            </div>
          {/each}
          {#if answersOf(q).length < MAX_CHOICES}
            <Button variant="soft" size="compact" onclick={() => addAnswer(q)}>
              <Plus size={16} />
              {m.canaquiz_answer_add()}
            </Button>
          {/if}
        {:else if q.kind === 'true_false'}
          <Select
            value={q.config.correct === false ? 'false' : 'true'}
            onValueChange={(v: string) => (q.config = { ...q.config, correct: v === 'true' })}
            label={m.canaquiz_tf_label()}
            options={[
              { value: 'true', label: m.canaquiz_tf_true() },
              { value: 'false', label: m.canaquiz_tf_false() },
            ]}
          />
        {:else if q.kind === 'pin' || q.kind === 'drop_pin'}
          <p class="text-text-muted text-sm">
            {q.kind === 'pin'
              ? m.canaquiz_pin_hint_author_pin()
              : m.canaquiz_pin_hint_author_drop()}
          </p>
          {#if !q.config.imageUrl}
            <p class="text-sm" role="status">{m.canaquiz_pin_needs_image()}</p>
          {/if}
        {:else if q.kind === 'slider'}
          <p class="text-text-muted text-sm">{m.canaquiz_slider_hint()}</p>
          <div class="grid grid-cols-2 gap-2">
            {#each
              [
                ['min', m.canaquiz_slider_min()],
                ['max', m.canaquiz_slider_max()],
                ['correct', m.canaquiz_slider_correct()],
                ['margin', m.canaquiz_slider_margin()],
              ] as const as [key, label] (key)
            }
              <Input
                type="number"
                {label}
                value={String(q.config[key] ?? '')}
                oninput={(e: Event) =>
                  setSliderField(q, key, (e.currentTarget as HTMLInputElement).value)
                }
              />
            {/each}
          </div>
        {:else if q.kind === 'ordering'}
          <p class="text-text-muted text-sm">{m.canaquiz_items_hint()}</p>
          {#each itemsOf(q) as _text, j (j)}
            <div class="flex items-center gap-2">
              <Input
                value={itemsOf(q)[j]}
                oninput={(e: Event) =>
                  setItems(
                    q,
                    itemsOf(q).map((t, k) =>
                      k === j ? (e.currentTarget as HTMLInputElement).value : t
                    )
                  )
                }
                placeholder={m.canaquiz_item_placeholder({ n: j + 1 })}
              />
              <Button
                variant="ghost"
                icon
                size="compact"
                aria-label={m.canaquiz_item_remove({ n: j + 1 })}
                disabled={itemsOf(q).length <= MIN_ORDER_ITEMS}
                onclick={() =>
                  setItems(
                    q,
                    itemsOf(q).filter((_, k) => k !== j)
                  )
                }
              >
                <Trash2 size={16} />
              </Button>
            </div>
          {/each}
          {#if itemsOf(q).length < MAX_ORDER_ITEMS}
            <Button variant="soft" size="compact" onclick={() => setItems(q, [...itemsOf(q), ''])}>
              <Plus size={16} />
              {m.canaquiz_item_add()}
            </Button>
          {/if}
        {:else if q.kind === 'scale'}
          <p class="text-text-muted text-sm">{m.canaquiz_scale_editor_hint()}</p>
          <Toggle
            checked={q.config.nps === true}
            onchange={(on: boolean) => setScale(q, { nps: on })}
            label={m.canaquiz_scale_nps()}
          />
          {#if q.config.nps !== true}
            <div class="grid grid-cols-2 gap-2">
              <Select
                value={String(q.config.min ?? 1)}
                onValueChange={(v: string) => setScale(q, { min: Number(v) })}
                label={m.canaquiz_scale_min()}
                options={[
                  { value: '0', label: '0' },
                  { value: '1', label: '1' },
                ]}
              />
              <Input
                type="number"
                label={m.canaquiz_scale_max()}
                value={String(q.config.max ?? '')}
                oninput={(e: Event) =>
                  setScale(q, {
                    max:
                      (e.currentTarget as HTMLInputElement).value.trim() === ''
                        ? Number.NaN
                        : Number((e.currentTarget as HTMLInputElement).value),
                  })
                }
              />
            </div>
          {/if}
          <div class="grid grid-cols-2 gap-2">
            <Input
              label={m.canaquiz_scale_min_label()}
              value={String(q.config.minLabel ?? '')}
              oninput={(e: Event) =>
                setScale(q, { minLabel: (e.currentTarget as HTMLInputElement).value })
              }
            />
            <Input
              label={m.canaquiz_scale_max_label()}
              value={String(q.config.maxLabel ?? '')}
              oninput={(e: Event) =>
                setScale(q, { maxLabel: (e.currentTarget as HTMLInputElement).value })
              }
            />
          </div>
        {:else if q.kind === 'open_answer'}
          <p class="text-text-muted text-sm">{m.canaquiz_open_editor_hint()}</p>
        {:else if q.kind === 'word_cloud'}
          <p class="text-text-muted text-sm">{m.canaquiz_cloud_editor_hint()}</p>
        {:else if q.kind === 'brainstorm'}
          <p class="text-text-muted text-sm">{m.canaquiz_brainstorm_editor_hint()}</p>
        {:else if q.kind === 'typed_answer'}
          <p class="text-text-muted text-sm">{m.canaquiz_accepted_hint()}</p>
          {#each acceptedOf(q) as _text, j (j)}
            <div class="flex items-center gap-2">
              <Input
                value={acceptedOf(q)[j]}
                oninput={(e: Event) =>
                  setAccepted(
                    q,
                    acceptedOf(q).map((t, k) =>
                      k === j ? (e.currentTarget as HTMLInputElement).value : t
                    )
                  )
                }
                placeholder={m.canaquiz_accepted_placeholder({ n: j + 1 })}
              />
              <Button
                variant="ghost"
                icon
                size="compact"
                aria-label={m.canaquiz_accepted_remove({ n: j + 1 })}
                disabled={acceptedOf(q).length <= 1}
                onclick={() =>
                  setAccepted(
                    q,
                    acceptedOf(q).filter((_, k) => k !== j)
                  )
                }
              >
                <Trash2 size={16} />
              </Button>
            </div>
          {/each}
          {#if acceptedOf(q).length < MAX_ACCEPTED_ANSWERS}
            <Button
              variant="soft"
              size="compact"
              onclick={() => setAccepted(q, [...acceptedOf(q), ''])}
            >
              <Plus size={16} />
              {m.canaquiz_accepted_add()}
            </Button>
          {/if}
        {/if}

        <QuestionImageField
          quizId={quiz?.id ?? null}
          imageUrl={String(q.config.imageUrl ?? '')}
          imageAlt={String(q.config.imageAlt ?? '')}
          onChange={(url, alt) => (questions[i] = withImage(q, url, alt))}
          onBusyChange={(busy) => (uploadsBusy += busy ? 1 : -1)}
        />

        {#if q.kind === 'pin' && typeof q.config.imageUrl === 'string' && q.config.imageUrl}
          <PinAreaEditor
            imageUrl={q.config.imageUrl}
            imageAlt={String(q.config.imageAlt ?? '')}
            area={{
              cx: Number(q.config.cx),
              cy: Number(q.config.cy),
              r: Number(q.config.r),
              ratio: Number(q.config.ratio),
            }}
            onChange={(area) => (q.config = { ...q.config, ...area })}
          />
        {/if}

        {#if q.kind !== 'slide'}
          <div class="grid grid-cols-2 gap-3">
            {#if !(UNSCORED_KINDS as readonly string[]).includes(q.kind)}
              <Select
                value={String(q.points)}
                onValueChange={(v: string) => (q.points = Number(v))}
                label={m.canaquiz_points_label()}
                options={[
                  { value: '1000', label: m.canaquiz_points_1000() },
                  { value: '2000', label: m.canaquiz_points_2000() },
                  { value: '0', label: m.canaquiz_points_0() },
                ]}
              />
            {/if}
            <Input
              type="number"
              value={q.timeLimitSec === null ? '' : String(q.timeLimitSec)}
              oninput={(e: Event) => {
                const raw = (e.currentTarget as HTMLInputElement).value;
                q.timeLimitSec = raw === '' ? null : Number(raw);
              }}
              label={m.canaquiz_time_label()}
              placeholder={m.canaquiz_time_placeholder()}
            />
          </div>
        {/if}
      </div>
    </Card>
  {/each}

  {#if questions.length < MAX_QUESTIONS}
    <Button variant="soft" onclick={addQuestion}>
      <Plus size={16} />
      {m.canaquiz_add_question()}
    </Button>
  {/if}

  {#if problem}
    <p class="text-red-err text-sm" role="alert">{problem}</p>
  {/if}

  <div class="flex justify-end">
    <Button onclick={save} disabled={saving || uploadsBusy > 0}>
      {saving ? m.canaquiz_saving() : m.canaquiz_save()}
    </Button>
  </div>
</div>
