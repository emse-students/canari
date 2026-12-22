/**
 * THE MONTH'S CALENDAR, AS ITS BDE PUBLISHED IT (owner, 2026-12-01): *"permettre aux gens de
 * telecharger l'emploi du temps comme certains peuvent deja le faire (pdf, png). Le bouton
 * n'apparait pas avant que ce soit pret, il apparait apres."*
 *
 * Asks the server for the published sheets of the month the agenda shows and exposes them to the
 * toolbar's download menu. It draws NOTHING itself: before publication `sheets` is empty and the
 * page draws no download entry at all - not a disabled one. The files are the frozen ones the
 * editor published (docs/wiki/frontend/modules/calendar.md, "A month is a saved project, and
 * publishing it freezes two files"), so every reader downloads the same sheet.
 *
 * THE SPACES ARE ALWAYS NAMED by {@link sheetLabel}, one sheet or several: a platform admin is
 * listed every space's sheet, and an unnamed one was taken for the sheet of the formation the
 * agenda was filtered on.
 */
import {
  downloadPublishedMonthSheet,
  listPublishedMonthSheets,
  type PublishedMonthSheet,
} from '$lib/associations/api';
import { monthKeyOf, monthSpaceLabel, monthSpacesLabel } from '$lib/calendar/monthProject';
import { showToast } from '$lib/stores/toast.svelte';
import { getSavedUserId } from '$lib/stores/user';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';

/** The spaces a sheet covers, named: "ICM · Saint-Etienne" or the list of them. */
export function sheetLabel(sheet: PublishedMonthSheet): string {
  return sheet.spaces?.length ? monthSpacesLabel(sheet.spaces) : monthSpaceLabel(sheet);
}

/**
 * Created during a component's initialisation (it owns an `$effect`). `getFocusDate` is read
 * reactively: any day of the month the agenda shows.
 */
export class PublishedMonthSheets {
  sheets = $state<PublishedMonthSheet[]>([]);
  /** `<sheet id>:<kind>` while that file downloads. */
  downloading = $state<string | null>(null);

  /**
   * NO SESSION, NO QUESTION (review of #4342): the route has no anonymous answer (D40), so an
   * anonymous `/calendar` would only collect a 401 on every month it shows. The saved user id is
   * the marker a signed-in reader leaves (`hasStoredSession` reads the same one).
   */
  private readonly signedIn = getSavedUserId() !== null;

  constructor(getFocusDate: () => Date) {
    const month = $derived(monthKeyOf(getFocusDate()));
    $effect(() => {
      const asked = month;
      let current = true;
      this.sheets = [];
      if (!this.signedIn) {
        Log.d('calendar.month-sheet: no session, the published sheets are not asked', {
          month: asked,
        });
        return;
      }
      listPublishedMonthSheets(asked)
        .then((found) => {
          if (!current) return;
          Log.d('calendar.month-sheet: published sheets', { month: asked, count: found.length });
          this.sheets = found;
        })
        .catch((err) => {
          // No entry is the honest answer when the question could not be asked; the log says why.
          Log.w('calendar.month-sheet: list failed, no entry drawn', { month: asked, err });
        });
      return () => {
        current = false;
      };
    });
  }

  /** Downloads one file of a sheet; one at a time, a failure is a toast and a log. */
  async download(sheet: PublishedMonthSheet, kind: 'pdf' | 'png'): Promise<void> {
    if (this.downloading) {
      Log.d('calendar.month-sheet: a download is already running', { kind });
      return;
    }
    this.downloading = `${sheet.id}:${kind}`;
    Log.d('calendar.month-sheet: download', { month: sheet.month, kind });
    try {
      await downloadPublishedMonthSheet(sheet, kind);
    } catch (err) {
      Log.w('calendar.month-sheet: download failed', { month: sheet.month, kind, err });
      showToast(m.common_download_failed(), 'error');
    } finally {
      this.downloading = null;
    }
  }
}
