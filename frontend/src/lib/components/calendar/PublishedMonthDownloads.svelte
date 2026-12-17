<script lang="ts">
  /**
   * THE MONTH'S CALENDAR, AS ITS BDE PUBLISHED IT (owner, 2026-12-01): *"permettre aux gens de
   * telecharger l'emploi du temps comme certains peuvent deja le faire (pdf, png). Le bouton
   * n'apparait pas avant que ce soit pret, il apparait apres."*
   *
   * Draws NOTHING until the server answers a published sheet for the month the agenda shows - not a
   * disabled button, not a placeholder: before publication there is no button at all. The files are
   * the frozen ones the editor published (docs/wiki/frontend/modules/calendar.md, "A month is a
   * saved project, and publishing it freezes two files"), so every reader downloads the same sheet.
   *
   * THE SPACES ARE ALWAYS NAMED, one sheet or several: a platform admin is listed every space's
   * sheet, and an unnamed one was taken for the sheet of the formation the agenda was filtered on.
   */
  import { FileDown, FileImage } from '@lucide/svelte';
  import Button from '$lib/components/ui/Button.svelte';
  import {
    downloadPublishedMonthSheet,
    listPublishedMonthSheets,
    type PublishedMonthSheet,
  } from '$lib/associations/api';
  import { monthKeyOf, monthSpaceLabel, monthSpacesLabel } from '$lib/calendar/monthProject';
  import { intlLocale } from '$lib/utils/intlLocale';
  import { showToast } from '$lib/stores/toast.svelte';
  import { getSavedUserId } from '$lib/stores/user';
  import { Log } from '$lib/utils/Log';
  import { m } from '$lib/paraglide/messages';

  interface Props {
    /** Any day of the month the agenda shows. */
    focusDate: Date;
  }

  let { focusDate }: Props = $props();

  const month = $derived(monthKeyOf(focusDate));
  const monthName = $derived(
    new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric' }).format(focusDate)
  );

  let sheets = $state<PublishedMonthSheet[]>([]);
  /** `<sheet id>:<kind>` while that file downloads. */
  let downloading = $state<string | null>(null);

  /**
   * NO SESSION, NO QUESTION (review of #4342): the route has no anonymous answer (D40), so an
   * anonymous `/calendar` would only collect a 401 on every month it shows. The saved user id is the
   * marker a signed-in reader leaves (`hasStoredSession` reads the same one); signing in navigates,
   * which mounts this again.
   */
  const signedIn = getSavedUserId() !== null;

  $effect(() => {
    const asked = month;
    let current = true;
    sheets = [];
    if (!signedIn) {
      Log.d('calendar.month-sheet: no session, the published sheets are not asked', {
        month: asked,
      });
      return;
    }
    listPublishedMonthSheets(asked)
      .then((found) => {
        if (!current) return;
        Log.d('calendar.month-sheet: published sheets', { month: asked, count: found.length });
        sheets = found;
      })
      .catch((err) => {
        // No button is the honest answer when the question could not be asked; the log says why.
        Log.w('calendar.month-sheet: list failed, no button drawn', { month: asked, err });
      });
    return () => {
      current = false;
    };
  });

  async function download(sheet: PublishedMonthSheet, kind: 'pdf' | 'png') {
    if (downloading) return;
    downloading = `${sheet.id}:${kind}`;
    try {
      await downloadPublishedMonthSheet(sheet, kind);
    } catch (err) {
      Log.w('calendar.month-sheet: download failed', { month: sheet.month, kind, err });
      showToast(m.common_download_failed(), 'error');
    } finally {
      downloading = null;
    }
  }
</script>

{#each sheets as sheet (sheet.id)}
  {@const label = m.calendar_month_download_label({
    month: monthName,
    space: sheet.spaces?.length ? monthSpacesLabel(sheet.spaces) : monthSpaceLabel(sheet),
  })}
  <div class="flex max-w-full min-w-0 flex-col gap-2" data-testid="published-month-sheet">
    <p class="text-text-muted text-xs font-bold first-letter:uppercase">{label}</p>
    <div class="flex flex-wrap gap-2">
      <Button
        variant="secondary"
        onclick={() => download(sheet, 'pdf')}
        disabled={downloading !== null}
        loading={downloading === `${sheet.id}:pdf`}
        aria-label={m.calendar_month_download_pdf({ label })}
        class="flex-1 basis-28"
      >
        <FileDown size={18} aria-hidden="true" />
        {m.calendar_export_format_pdf()}
      </Button>
      <Button
        variant="secondary"
        onclick={() => download(sheet, 'png')}
        disabled={downloading !== null}
        loading={downloading === `${sheet.id}:png`}
        aria-label={m.calendar_month_download_png({ label })}
        class="flex-1 basis-28"
      >
        <FileImage size={18} aria-hidden="true" />
        {m.calendar_export_format_png()}
      </Button>
    </div>
  </div>
{/each}
