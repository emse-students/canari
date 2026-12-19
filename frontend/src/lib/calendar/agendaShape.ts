import {
  AGENDA_COLUMN_QUERY,
  SCHEDULE_AGENDA_QUERY,
  isAgendaColumnViewport,
  isScheduleAgendaViewport,
} from '$lib/utils/viewport';

/**
 * THE THREE SHAPES OF THE AGENDA PAGE (owner, 2026-12-18), decided from the viewport alone.
 *
 *   - `phone`  below 768px: a mini month poster, the selected day's list, the event in a bottom sheet.
 *   - `drawer` 768px up to the column width: the poster at full size, the "A venir" list in a drawer.
 *   - `column` from the column width up: the poster and ONE "A venir" column beside it.
 *
 * The queries are the ones `viewport.ts` owns, so the class a breakpoint gives the markup and the
 * answer the script reads cannot drift apart.
 */
export type AgendaShape = 'phone' | 'drawer' | 'column';

/** The shape the page draws now. Desktop-first under SSR, corrected by the mount that follows. */
export function agendaShape(): AgendaShape {
  if (isScheduleAgendaViewport()) return 'phone';
  return isAgendaColumnViewport() ? 'column' : 'drawer';
}

/** Both queries `agendaShape` depends on, for a listener that must re-ask when either flips. */
export const AGENDA_SHAPE_QUERIES = [SCHEDULE_AGENDA_QUERY, AGENDA_COLUMN_QUERY] as const;
