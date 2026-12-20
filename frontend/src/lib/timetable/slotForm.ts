import { MAX_SLOT_TITLE, type SlotValue } from './personalLayer';

/** What the "Ajouter un creneau" form holds: wall-time strings as the date fields give them. */
export interface SlotForm {
  title: string;
  allDay: boolean;
  /** `YYYY-MM-DDTHH:mm` (timed). */
  start: string;
  end: string;
  /** `YYYY-MM-DD` (all-day). */
  day: string;
}

export type SlotFormResult =
  | { ok: true; slot: SlotValue }
  | { ok: false; reason: 'title' | 'end' | 'invalid' };

const DAY_MS = 86_400_000;
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * The layer's own-slot value for a form: a timed slot as two ISO instants, an all-day one as its day and
 * the NEXT day (the end of an all-day event is exclusive, as the parser reads it). Pure: the wall time is
 * read in the device's zone, so a slot keeps its hour wherever the member travels.
 */
export function slotFromForm(form: SlotForm): SlotFormResult {
  const title = form.title.trim().slice(0, MAX_SLOT_TITLE);
  if (title === '') return { ok: false, reason: 'title' };
  if (form.allDay) {
    const [y, mo, d] = form.day.split('-').map(Number);
    if (!y || !mo || !d) return { ok: false, reason: 'invalid' };
    const next = new Date(y, mo - 1, d + 1);
    if (Number.isNaN(next.getTime())) return { ok: false, reason: 'invalid' };
    const nextDay = `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
    return { ok: true, slot: { t: title, s: form.day, e: nextDay, ad: true } };
  }
  const start = new Date(form.start);
  const end = new Date(form.end);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    return { ok: false, reason: 'invalid' };
  }
  if (end.getTime() <= start.getTime()) return { ok: false, reason: 'end' };
  if (end.getTime() - start.getTime() > 31 * DAY_MS) return { ok: false, reason: 'invalid' };
  return { ok: true, slot: { t: title, s: start.toISOString(), e: end.toISOString(), ad: false } };
}
