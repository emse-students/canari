<script lang="ts">
  import type { Snippet } from 'svelte';
  import BackArrow from './BackArrow.svelte';
  import type { Crumb } from '$lib/components/navigation/breadcrumb';
  import { m } from '$lib/paraglide/messages';
  import { resolveHeaderBack } from './pageHeaderBack';

  interface Props {
    /** The page title. Already localized by the caller. */
    title: string;
    /**
     * The route this page is a sub-page OF: draws the ONE back arrow, at the left of the title, with
     * no text (owner, 2026-12-08, every platform).
     *
     * ONLY FOR A PAGE ONE ACTUALLY ARRIVES AT FROM THERE. The agenda carried a back link to
     * `/associations` while being a top-level destination in the navigation, so following it sent
     * the reader somewhere they had never been; it was deleted rather than moved here.
     */
    backHref?: string;
    /** The accessible name of the arrow ("Retour aux associations"); "Retour" when omitted. */
    backLabel?: string;
    /**
     * The full path to this page (root first, the current page last), for a page nested more than
     * one level deep. Only its parent is used: the arrow goes to the previous crumb and the path
     * itself is not drawn. `backHref` wins when both are passed.
     */
    crumbs?: Crumb[];
    /**
     * `2` when another page heading already owns the document's h1 (the settings hub beside an open
     * section on a wide window): the heading keeps its look and is announced as a level 2.
     */
    headingLevel?: 1 | 2;
    /** One line under the title. Omit for a page whose title says everything. */
    subtitle?: string;
    /** Controls on the title's own line, at the far end (a "publish" button, a filter). */
    actions?: Snippet;
    /**
     * Keep the actions on the title's row on a phone too, instead of stacking them under it. ONLY for
     * a header whose actions are a couple of ICON buttons (the Calendrier's links and settings): the
     * stacking below exists for wide labelled buttons squeezing a long title.
     */
    inlineActions?: boolean;
    /** Anything that belongs to the header but below the title row (pills, a search field). */
    children?: Snippet;
  }

  let {
    title,
    subtitle,
    backHref,
    backLabel,
    crumbs,
    headingLevel = 1,
    actions,
    inlineActions = false,
    children,
  }: Props = $props();

  const back = $derived(
    resolveHeaderBack(backHref, backLabel, crumbs, {
      generic: m.common_back(),
      named: (label) => m.common_back_to({ label }),
    })
  );
</script>

<!--
  THE ONE PAGE HEADING, AND THE ONE BACK PATTERN (`backPatternGuard.test.ts` refuses every other).

  BACK IS A SINGLE ARROW AT THE TOP LEFT, NO TEXT, THE TITLE BESIDE IT (owner, 2026-12-08, after
  reviewing every screen on web, Android and iOS: "Retour aux ..." links, breadcrumbs and hand-made
  arrows each said it differently). The arrow is a ghost icon `Button` (40 px, the row height) so it
  is a real tap target, and a link carrying `data-back-link`, which `backToOrigin.ts` turns into a
  history step when the app itself brought the reader here and leaves as the explicit parent link
  otherwise: deterministic, never a guess. The system back gesture and button do the same thing.

  NO ICON BESIDE THE TITLE (user, 2026-09-09: the agenda, the shop and the dashboard each drew their
  own logo beside the title). The back arrow is navigation, not decoration, and appears only on a
  sub-page. The navigation already carries the icons.

  The sizes are the majority convention measured across all 34 routes - `text-2xl` bold, `text-sm`
  muted underneath - which the feed, the shop, the agenda and twenty others already used. The two
  outliers were notifications at `text-xl` and the legal pages at `text-3xl`.

  `font-display` is NOT set here on purpose: `app.css` already gives every `h1` the display face
  (and, since 2026-11-09, ONLY `h1`: `h2..h6` are body), so the class the feed carried was a no-op
  that made one page look deliberate and the rest accidental.
-->
<header class="mb-6">
  <!--
    THE ACTIONS GO UNDER THE TITLE ON A PHONE, and this is not a preference.

    Measured on `/associations` at 393px, 2026-09-09: the two action buttons are `shrink-0` at a
    combined 243.4px of a 355px row, which leaves the title's column **99.6px**. "Associations" is
    wider than that and does not break, so the word overflowed its box and painted straight over the
    "Listes" button - the overlap the user reported (*"L'en-tete de la page associations est moche +
    chevauchements"*) - while the subtitle wrapped into four lines beside it.

    It is fixed HERE rather than on that page because `PageHeader` is the one heading of all 34
    routes: every page with two or more actions had the same squeeze waiting for a long enough
    title, which is the other half of the report (*"Verifier les autres pages sur device"*).

    Stacked and wrapping below `sm`, unchanged from 640px up where the row genuinely has the width.
    `break-words` stays as the floor: a single unbreakable word - an association's name on a detail
    page - must wrap rather than escape its box, whatever the width turns out to be.
  -->
  <div
    class="flex gap-3 {inlineActions
      ? 'flex-row items-start justify-between'
      : 'flex-col items-stretch sm:flex-row sm:items-start sm:justify-between'}"
  >
    <div class="flex min-w-0 items-start gap-1">
      {#if back}
        <BackArrow href={back.href} label={back.label} />
      {/if}
      <div class="min-w-0 {back ? 'pt-1' : ''}">
        <h1
          aria-level={headingLevel === 2 ? 2 : undefined}
          class="text-text-main text-2xl font-bold break-words"
        >
          {title}
        </h1>
        {#if subtitle}
          <p class="text-text-muted mt-0.5 text-sm">{subtitle}</p>
        {/if}
      </div>
    </div>
    {#if actions}
      <div
        class="flex items-center gap-2 {inlineActions
          ? 'shrink-0'
          : 'flex-wrap sm:shrink-0 sm:flex-nowrap'}"
        data-header-actions
      >
        {@render actions()}
      </div>
    {/if}
  </div>
  {#if children}
    <div class="mt-4">{@render children()}</div>
  {/if}
</header>
