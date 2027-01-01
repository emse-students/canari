<script lang="ts">
  import { fromAction } from 'svelte/attachments';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { paidMethodOf } from '$lib/forms/paymentMethod';
  import { ChevronDown, ChevronRight, Download, X } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import AnswerReview from './AnswerReview.svelte';
  import { reviewStatusClass, reviewStatusLabel } from '$lib/forms/answerReview';
  import type { Snippet } from 'svelte';
  import { SvelteSet } from 'svelte/reactivity';
  import { reportClipped } from '$lib/actions/reportClipped';
  import { statusClass, statusLabel } from '$lib/forms/paymentStatus';
  import { isGuestAnswer } from '$lib/forms/responsesView';
  import { formatAnonymousAnswerWeek } from '$lib/forms/answerWeek';
  import {
    downloadFormAnswerFile,
    fileAnswerWords,
    type FormItem,
    type ReviewStatus,
    type Submission,
  } from '$lib/forms/api';
  import { FILE_QUESTION_TYPE } from '$lib/forms/fileQuestion';
  import { downloadDecryptedFile } from '$lib/utils/fileDownload';
  import { showToast } from '$lib/stores/toast.svelte';
  import { Log } from '$lib/utils/Log';
  import type { AnsweredItem } from '$lib/forms/submissionTable';
  import {
    answerColumns,
    answeredItems,
    maxAnswerColumns,
    panelAddsNothing,
    guestShownName,
    submitterName,
  } from '$lib/forms/submissionTable';
  import { m } from '$lib/paraglide/messages';
  import {
    cursusSourceText,
    identityCellText,
    respondentChoiceLabel,
    type DeclaredField,
  } from '$lib/forms/respondentFields';

  /**
   * ONE FORM'S RESPONSES, AND THE ANSWERS IN THEM.
   *
   * This was four fixed columns inside the list page - date, name, status, amount - and no answer
   * anywhere, so the one thing a manager opens the accordion for was the one thing it did not show.
   * The answers were already in the browser: `getSubmissions` returns them and `getForms` returns
   * the questions that label them. Nothing here fetches anything.
   *
   * WHAT IS A COLUMN IS DECIDED BY THE FORM, not by the viewport and not by a setting - see
   * `submissionTable.ts`. Everything a column cannot hold reads in the row's panel, so a form of
   * twenty paragraphs and a form of three short questions both lay themselves out correctly.
   *
   * THAT RULE DECIDES THE STATUS AND AMOUNT COLUMNS TOO, and since 2026-09-21 it is applied to them:
   * a FREE form draws neither, because both are one repeated value down the whole table, and the
   * ~180px each of them cost buys a fourth question instead. For the same reason a row whose panel
   * would only repeat its own line has no chevron - `panelAddsNothing` - so nothing on screen is a
   * control that opens a box a reader has already read.
   *
   * The table is the `sm`-and-up layout only. Below it the same rows are cards: a five-column table
   * already overflowed a phone before any answer was added to it, and a horizontal scrollbar is not
   * a reading of anything. The two layouts share every piece through snippets, so the status pill,
   * the panel and the two controls have ONE definition each.
   */
  interface Props {
    /** The form these responses answer - what a file answer's download is asked of. */
    formId: string;
    /** The form's questions - the labels every answer is read through. */
    items: FormItem[];
    /**
     * Whether this form asks for money, which is what decides the status and amount columns.
     *
     * Passed rather than inferred from the submissions: a paid form whose responses are all still
     * `pending` would infer as free, and a column must not appear the day somebody finally pays.
     */
    requiresPayment: boolean;
    /**
     * An anonymous form's rows have no author and only a WEEK: the name column is not drawn (it would
     * be one blank down the whole table) and the date reads as its week (`answerWeek.ts`), never a day
     * or a time (neither is stored).
     */
    anonymous?: boolean;
    submissions: Submission[];
    /** The submission currently being deleted, so its control can say so. */
    deletingId: string | null;
    onDelete: (sub: Submission) => void;
    /**
     * A row's payment actions - mark a cash answer paid, refund a paid one - drawn by the screen that
     * owns them (`FormResponsesPanel.svelte`), beside the delete control.
     */
    rowActions?: Snippet<[Submission]>;
    /**
     * Who answered, as the form kept it (owner, 2026-11-16): the promo and formation, status and
     * campus columns, after the name - `identityColumnsOf`, decided by the form like every column.
     */
    identityColumns?: DeclaredField[];
    /** Whether each row says where its cursus came from (`showsCursusSource`). */
    cursusSource?: boolean;
  }

  let {
    formId,
    items,
    requiresPayment,
    anonymous = false,
    submissions,
    deletingId,
    onDelete,
    rowActions,
    identityColumns = [],
    cursusSource = false,
  }: Props = $props();

  const columns = $derived(answerColumns(items ?? [], maxAnswerColumns(requiresPayment)));

  /**
   * Every submission's answers, read once per render rather than per cell.
   *
   * The table asks for them twice on every row - once for the columns, once for the panel - and the
   * card layout a third time. Reading them per cell made the work quadratic in the number of
   * questions for no gain: the answers do not change while the accordion is open.
   */
  const answersById = $derived.by(() => {
    // A file answer reads as a word, never as its id: "file", or "file deleted" once purged.
    const words = fileAnswerWords(submissions);
    return new Map(
      submissions.map((sub) => [sub.id, answeredItems(items ?? [], sub.answers, words, sub.lines)])
    );
  });

  /**
   * The reviews just saved, by submission id: what the pill and the panel read before the list is
   * fetched again. A manager's review is drawn on every NAMED form and never on an anonymous one
   * (the server refuses it there, `answer-review.ts`).
   */
  let reviews = $state<Record<string, { status: ReviewStatus | null; note: string | null }>>({});
  const reviewable = $derived(!anonymous);
  const reviewOf = (sub: Submission) =>
    reviews[sub.id] ?? { status: sub.reviewStatus ?? null, note: sub.reviewNote ?? null };

  /** The file being downloaded, so its control can say so. */
  let downloadingFileId = $state<string | null>(null);

  /**
   * The live file one answer cites, with the name it is saved under - or null when the answer is
   * not a file, or its file was purged (its text then already reads "file deleted").
   */
  function liveFile(sub: Submission, item: FormItem): { id: string; name: string } | null {
    if (item.type !== FILE_QUESTION_TYPE) return null;
    const id = sub.answers?.[item.id];
    if (typeof id !== 'string') return null;
    const name = sub.fileNames?.[id];
    return name ? { id, name } : null;
  }

  async function downloadFile(file: { id: string; name: string }) {
    Log.d('FormSubmissionsTable', `downloading answer file ${file.id}`);
    downloadingFileId = file.id;
    try {
      await downloadDecryptedFile(await downloadFormAnswerFile(formId, file.id), file.name);
    } catch (e) {
      Log.d('FormSubmissionsTable', `answer file download failed: ${String(e)}`);
      showToast(m.form_answer_file_download_error());
    } finally {
      downloadingFileId = null;
    }
  }

  /** Which rows have their answer panel open. */
  let expanded = $state<Record<string, boolean>>({});

  function toggle(id: string) {
    expanded = { ...expanded, [id]: !expanded[id] };
  }

  /**
   * The cells that are NOT showing their answer in full, as `<submission id>:<item id>`.
   *
   * Filled by the cells themselves through `reportClipped`, because only the browser knows whether a
   * string fits a box. Nothing else may decide it: a character count stood here until 2026-09-22 and
   * gave a reader rows that expanded next to rows that did not, on answers of the same length.
   */
  const clippedCells = new SvelteSet<string>();

  const cellKey = (submissionId: string, itemId: string) => `${submissionId}:${itemId}`;

  function noteClipped(key: string, clipped: boolean) {
    if (clipped) clippedCells.add(key);
    else clippedCells.delete(key);
  }

  /** Formats an ISO date string as "DD/MM/YYYY HH:MM", or as its week on an anonymous form. */
  function formatDate(iso: string): string {
    if (anonymous) return formatAnonymousAnswerWeek(iso);
    const d = new Date(iso);
    const p = (n: number) => String(n).padStart(2, '0');
    return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  /** Formats cents as a currency string, or "-" for zero. */
  function formatAmount(cents: number): string {
    if (!cents) return '-';
    return (cents / 100).toLocaleString(intlLocale(), {
      style: 'currency',
      currency: 'eur',
    });
  }
</script>

<!-- A paid answer says HOW it paid ("Payé · Lydia", "Payé · espèces"): the cash desk and the
     Lydia statement are two different places to check it. -->
{#snippet statusPill(sub: Submission)}
  <span
    class="inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap {statusClass(
      sub.paymentStatus
    )}"
  >
    {#if paidMethodOf(sub)}
      {m.form_responses_status_with_method({
        status: statusLabel(sub.paymentStatus),
        method:
          paidMethodOf(sub) === 'cash'
            ? m.form_responses_method_cash()
            : m.form_responses_method_online(),
      })}
    {:else if sub.paidTwinOverCapacity}
      {m.form_responses_waiting_refund_owed({ status: statusLabel(sub.paymentStatus) })}
    {:else}
      {statusLabel(sub.paymentStatus)}
    {/if}
  </span>
{/snippet}

<!-- The submitter, and a GUEST's answer (a public form's link, no account) marked as one: its name
     is what the guest typed when the form asked (owner, 2026-11-06), ALWAYS beside the reference it
     was given when it paid and the badge, so a typed name never passes for an account's. -->
<!-- When the respondent changed their answer afterwards (migration 166): the date of the last
     change, under the date it was sent. No history is kept, only the last moment. -->
{#snippet editedMark(sub: Submission)}
  {#if sub.editedAt}
    <span class="block font-sans italic">
      {m.form_responses_edited_at({ date: formatDate(sub.editedAt) })}
    </span>
  {/if}
{/snippet}

<!-- G-SEATS: an answer that took several seats says how many and names the guests, so the
     organiser reads the party and not only the person who answered. -->
{#snippet seatsMark(sub: Submission)}
  {#if (sub.seats ?? 1) > 1}
    <span class="block font-sans" data-testid="answer-seats">
      {m.form_answer_party_seats({ count: sub.seats ?? 1 })}
      {#if sub.seatNames?.length}
        <span class="block">{m.form_answer_party_guests({ names: sub.seatNames.join(', ') })}</span>
      {/if}
    </span>
  {/if}
{/snippet}

<!-- G-DEPOSIT: an answer paid in two times says what it paid up front and whether the balance came. -->
{#snippet depositMark(sub: Submission)}
  {#if sub.depositCents != null}
    <span class="block font-sans" data-testid="answer-deposit">
      {sub.balancePaidAt
        ? m.form_answer_deposit_settled({ deposit: formatAmount(sub.depositCents) })
        : m.form_answer_deposit_owed({ deposit: formatAmount(sub.depositCents) })}
    </span>
  {/if}
{/snippet}

{#snippet reviewPill(sub: Submission)}
  {const review = $derived(reviewOf(sub))}
  {#if review.status}
    <span
      class="ml-2 inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold whitespace-nowrap {reviewStatusClass(
        review.status
      )}"
      data-testid="review-pill"
    >
      {reviewStatusLabel(review.status)}
    </span>
  {/if}
{/snippet}

{#snippet submitter(sub: Submission)}
  {#if isGuestAnswer(sub, anonymous)}
    {const given = $derived(guestShownName(sub))}
    <span class="inline-flex items-center gap-2">
      {#if given}<span data-testid="guest-name">{given}</span>{/if}
      {#if sub.reference}<span class="font-mono text-xs">{sub.reference}</span>{/if}
      <span
        class="bg-control-fill text-text-main rounded-full px-2 py-0.5 text-xs font-bold"
        data-testid="guest-badge"
      >
        {m.form_submitter_guest()}
      </span>
    </span>
  {:else}
    {submitterName(sub)}
  {/if}
  {@render reviewPill(sub)}
{/snippet}

<!-- Disabled, rather than absent, when the panel holds nothing new: the control keeps its place in
     the row, so the columns of a table whose rows differ still line up under their headers. -->
{#snippet expandControl(sub: Submission, answered: AnsweredItem[], drawn: FormItem[])}
  <Button
    variant="ghost"
    size="compact"
    icon
    onclick={() => toggle(sub.id)}
    disabled={
      !reviewable &&
      panelAddsNothing(answered, drawn, (itemId) => clippedCells.has(cellKey(sub.id, itemId)))
    }
    aria-expanded={expanded[sub.id] === true}
    aria-label={expanded[sub.id] ? m.form_list_answers_hide() : m.form_list_answers_show()}
    title={expanded[sub.id] ? m.form_list_answers_hide() : m.form_list_answers_show()}
  >
    {#if expanded[sub.id]}
      <ChevronDown size={16} />
    {:else}
      <ChevronRight size={16} />
    {/if}
  </Button>
{/snippet}

{#snippet deleteControl(sub: Submission)}
  {@render rowActions?.(sub)}
  <Button
    variant="ghost"
    size="compact"
    icon
    onclick={() => onDelete(sub)}
    disabled={deletingId === sub.id}
    aria-label={m.form_list_delete_response_title()}
    title={m.form_list_delete_response_title()}
  >
    <X size={13} />
  </Button>
{/snippet}

<!-- Every answer this person gave, label above value. A two-column grid from `sm` up, because a
     label and a short answer side by side waste the width the panel was opened to use, while a
     paragraph needs all of it - so a long answer spans both. -->
{#snippet answersPanel(sub: Submission)}
  {const answered = $derived(answersById.get(sub.id) ?? [])}
  {#if answered.length === 0}
    <p class="text-text-muted text-xs">{m.form_list_answers_none()}</p>
  {:else}
    <dl class="grid gap-x-6 gap-y-3 sm:grid-cols-2">
      {#each answered as { item, text, comment = '' } (item.id)}
        {const file = $derived(liveFile(sub, item))}
        <div class={text.length > 80 || comment.length > 80 ? 'sm:col-span-2' : ''}>
          <dt class="text-text-muted text-2xs font-semibold whitespace-pre-line">
            {item.label}
          </dt>
          {#if file}
            <dd class="mt-0.5">
              <Button
                variant="bare"
                onclick={() => void downloadFile(file)}
                disabled={downloadingFileId === file.id}
                class="text-text-main hover:text-accent-text inline-flex max-w-full items-center gap-1.5 text-sm font-medium underline-offset-2 hover:underline"
                title={m.form_answer_file_download()}
              >
                <Download size={14} class="shrink-0" />
                <span class="truncate">{file.name}</span>
              </Button>
            </dd>
            {#if sub.userId === null}
              <!-- A guest's file: stored after its type and size were read, never opened (decision 2026-12-17). -->
              <dd class="text-text-muted text-2xs mt-0.5" data-testid="guest-file-note">
                {m.form_responses_guest_file_note()}
              </dd>
            {/if}
          {:else}
            {#if text !== ''}
              <dd class="text-text-main mt-0.5 text-sm break-words whitespace-pre-wrap">{text}</dd>
            {/if}
            {#if comment !== ''}
              <dd
                class="text-text-muted border-cn-border mt-0.5 border-l-2 pl-2 text-sm break-words whitespace-pre-wrap"
                data-testid="answer-comment"
                title={m.form_list_answer_comment()}
              >
                {comment}
              </dd>
            {/if}
          {/if}
        </div>
      {/each}
    </dl>
  {/if}
  {#if reviewable}
    {const review = $derived(reviewOf(sub))}
    {#key sub.id}
      <AnswerReview
        {formId}
        submissionId={sub.id}
        status={review.status}
        note={review.note}
        onSaved={(saved) => (reviews = { ...reviews, [sub.id]: saved })}
      />
    {/key}
  {/if}
{/snippet}

<!-- FROM `sm` UP: the table. -->
<div class="hidden overflow-x-auto sm:block">
  <table class="w-full text-sm">
    <thead>
      <tr class="text-text-muted border-cn-border border-b text-left text-xs font-bold">
        <th class="w-10 pb-2"><span class="sr-only">{m.form_list_answers_show()}</span></th>
        <th class="pr-4 pb-2 whitespace-nowrap">
          {anonymous ? m.form_list_col_week() : m.form_list_col_date()}
        </th>
        {#if !anonymous}
          <th class="pr-4 pb-2 whitespace-nowrap">{m.form_list_col_name()}</th>
        {/if}
        {#each identityColumns as field (field)}
          <th class="pr-4 pb-2 whitespace-nowrap" data-testid="identity-col-{field}">
            {respondentChoiceLabel(field)}
          </th>
          {#if field === 'cursus' && cursusSource}
            <th class="pr-4 pb-2 whitespace-nowrap" data-testid="identity-col-source">
              {m.form_respondent_source_header()}
            </th>
          {/if}
        {/each}
        {#each columns as column (column.id)}
          <!-- The width lives on a DIV, not on the cell: `max-width` on a `<th>` or `<td>` is a
               suggestion under auto table layout and the browser widens it anyway, so the column was
               never bounded and `truncate` never fired. A block inside the cell is. -->
          <th class="pr-4 pb-2">
            <div class="max-w-48 truncate" title={column.label}>{column.label}</div>
          </th>
        {/each}
        {#if requiresPayment}
          <th class="pr-4 pb-2 whitespace-nowrap">{m.form_list_col_status()}</th>
          <th class="pr-4 pb-2 whitespace-nowrap">{m.form_list_col_amount()}</th>
        {/if}
        <th class="pb-2"></th>
      </tr>
    </thead>
    <tbody class="divide-cn-border/50 divide-y">
      {#each submissions as sub (sub.id)}
        {const answered = $derived(answersById.get(sub.id) ?? [])}
        <tr class="text-text-main">
          <td class="py-2">{@render expandControl(sub, answered, columns)}</td>
          <td class="text-text-muted py-2 pr-4 font-mono text-xs whitespace-nowrap">
            {formatDate(sub.createdAt)}{@render editedMark(sub)}{@render seatsMark(
              sub
            )}{@render depositMark(sub)}
          </td>
          {#if !anonymous}
            <td class="py-2 pr-4 whitespace-nowrap">{@render submitter(sub)}</td>
          {/if}
          {#each identityColumns as field (field)}
            {const text = $derived(identityCellText(sub.respondentIdentity, field))}
            <td class="py-2 pr-4 text-xs whitespace-nowrap">
              {#if text}{text}{:else}<span class="text-text-muted">-</span>{/if}
            </td>
            {#if field === 'cursus' && cursusSource}
              {const source = $derived(cursusSourceText(sub.respondentIdentity))}
              <td class="py-2 pr-4 text-xs whitespace-nowrap" data-testid="identity-source-cell">
                {#if source}{source}{:else}<span class="text-text-muted">-</span>{/if}
              </td>
            {/if}
          {/each}
          {#each columns as column (column.id)}
            {const text = $derived(answered.find((a) => a.item.id === column.id)?.text)}
            <td class="py-2 pr-4">
              <div
                class="max-w-48 truncate"
                title={text ?? ''}
                {@attach fromAction(reportClipped, () => ({
                  key: cellKey(sub.id, column.id),
                  text: text ?? '',
                  onMeasure: noteClipped,
                }))}
              >
                {#if text}{text}{:else}<span class="text-text-muted">-</span>{/if}
              </div>
            </td>
          {/each}
          {#if requiresPayment}
            <td class="py-2 pr-4">{@render statusPill(sub)}</td>
            <!-- A refunded amount is struck through: it was received, and went back. -->
            <td
              class="py-2 pr-4 text-xs font-medium {sub.paymentStatus === 'refunded'
                ? 'line-through'
                : ''}"
            >
              {formatAmount(sub.totalPaid)}
            </td>
          {/if}
          <td class="py-2">
            <div class="flex items-center justify-end gap-1">{@render deleteControl(sub)}</div>
          </td>
        </tr>
        {#if expanded[sub.id]}
          <tr>
            <td
              colspan={
                columns.length +
                identityColumns.length +
                (cursusSource ? 1 : 0) +
                (requiresPayment ? 6 : 4) -
                (anonymous ? 1 : 0)
              }
              class="bg-cn-border/10 px-3 py-3"
            >
              {@render answersPanel(sub)}
            </td>
          </tr>
        {/if}
      {/each}
    </tbody>
  </table>
</div>

<!-- BELOW `sm`: the same rows as cards. -->
<ul class="space-y-2 sm:hidden">
  {#each submissions as sub (sub.id)}
    {const answered = $derived(answersById.get(sub.id) ?? [])}
    <li class="border-cn-border rounded-2xl border bg-(--cn-surface) p-3">
      <div class="flex items-start gap-2">
        <div class="min-w-0 flex-1">
          <p class="text-text-muted text-2xs font-mono">
            {formatDate(sub.createdAt)}{@render editedMark(sub)}{@render seatsMark(
              sub
            )}{@render depositMark(sub)}
          </p>
          {#if !anonymous}
            <p class="text-text-main truncate font-semibold">{@render submitter(sub)}</p>
          {/if}
          {#if identityColumns.length > 0}
            <p class="text-text-muted text-xs">
              {identityColumns
                .map((field) =>
                  field === 'cursus' && cursusSource
                    ? [
                        identityCellText(sub.respondentIdentity, field),
                        cursusSourceText(sub.respondentIdentity),
                      ]
                        .filter(Boolean)
                        .join(' ')
                    : identityCellText(sub.respondentIdentity, field)
                )
                .filter(Boolean)
                .join(' · ')}
            </p>
          {/if}
          {#if requiresPayment}
            <p class="mt-1 flex items-center gap-2">
              {@render statusPill(sub)}
              <span class="text-text-muted text-xs font-medium">{formatAmount(sub.totalPaid)}</span>
            </p>
          {/if}
        </div>
        <div class="flex shrink-0 flex-wrap items-center justify-end gap-1">
          {@render expandControl(sub, answered, [])}
          {@render deleteControl(sub)}
        </div>
      </div>
      {#if expanded[sub.id]}
        <div class="border-cn-border/60 mt-3 border-t pt-3">
          {@render answersPanel(sub)}
        </div>
      {/if}
    </li>
  {/each}
</ul>
