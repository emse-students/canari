/**
 * THE LIFE OF A DOSSIER, as both sides show it: where it stands, when it will be destroyed, and the
 * life cycle lines of the talk (docs/wiki/vss-reporting.md, "Life of a dossier").
 *
 * The STATE is read from the signed log by the core (`state_view`), never from the server. The WEEKS
 * (closure, destruction, erase) are the server's own columns, served beside the log: they only DRAW a date,
 * and a server that lied about one could only misdraw it, never make a phone act.
 */
import { m } from '$lib/paraglide/messages';
import { intlLocale } from '$lib/utils/intlLocale';
import { decodeMessage } from './content';
import { RETENTION_YEARS_RANGE } from './document';

/** Where a dossier stands (`CaseState` in the core). */
type CaseState = 'received' | 'taken' | 'closed' | 'withdrawn';

/** What a life cycle entry did. */
type LifeKind =
  | 'take-charge'
  | 'close'
  | 'reopen'
  | 'extend-retention'
  | 'withdraw'
  | 'erase-request'
  | 'erase-cancel'
  | 'consent'
  | 'consent-revoked'
  | 'export';

/** `state_view` in the core. */
export interface CaseView {
  state: CaseState;
  /** The referent who took charge or closed it. */
  by: string | null;
  /** The retention of a closed dossier, in years. */
  years: number | null;
  erasePending: boolean;
  /** The depositor's consent to one export stands. */
  consentOpen: boolean;
  life: { seq: number; account: string | null; kind: LifeKind; years: number | null }[];
}

/** The weeks the server keeps, as Mondays (`YYYY-MM-DD`), served beside a log. */
export interface LifeWeeks {
  closedWeek: string | null;
  destroyWeek: string | null;
  eraseDueWeek: string | null;
}

/** A sealed text of the log, by kind (`TextKind` in the core). */
export interface SealedText {
  seq: number;
  account: string | null;
  text: string | null;
  kind: 'report' | 'message' | 'consent' | 'consent-revoked' | 'export';
}

/** A life cycle line of the talk. `text` is what a consent or an export says it covers. */
export interface LifeLine {
  kind: 'life';
  seq: number;
  /** The referent who acted, null for the depositor. */
  account: string | null;
  event: LifeKind;
  years: number | null;
  text: string | null;
}

/**
 * Why a retention extension typed by a referent cannot be sent, or null when it can: a closed
 * dossier may only be kept LONGER than it is (the core voids anything else, and a retry never helps),
 * within the form's range. Judged before the confirmation, so a doomed act is never offered.
 */
export function extensionProblem(typed: string | number, current: number | null): string | null {
  // A number input bound in Svelte holds a number (or an empty string), not the typed text.
  const text = String(typed).trim();
  const years = text === '' ? NaN : Number(text);
  if (
    !Number.isInteger(years) ||
    years < RETENTION_YEARS_RANGE.min ||
    years > RETENTION_YEARS_RANGE.max
  ) {
    return m.vss_ref_life_extend_range({
      min: RETENTION_YEARS_RANGE.min,
      max: RETENTION_YEARS_RANGE.max,
    });
  }
  if (current !== null && years <= current) return m.vss_ref_life_extend_min({ years: current });
  return null;
}

/** The week a Monday starts, in the reader's language: "14 December 2026". */
export function weekLabel(week: string): string {
  const day = new Date(`${week}T12:00:00Z`);
  return new Intl.DateTimeFormat(intlLocale(), {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(day);
}

/** The messages of a log, without the entries of the life cycle that carry a text. */
export function onlyMessages<T extends { kind?: string }>(texts: T[]): T[] {
  return texts.filter((text) => text.kind === undefined || text.kind === 'message');
}

/**
 * The life cycle lines of a dossier, in order, from the core's view and the texts it opened: a consent or
 * an export says in its own text what it covers.
 */
export function lifeLines(view: CaseView, texts: SealedText[]): LifeLine[] {
  return view.life.map((entry) => {
    const sealed = texts.find((t) => t.seq === entry.seq);
    const said = sealed?.text ? decodeMessage(sealed.text) : null;
    return {
      kind: 'life',
      seq: entry.seq,
      account: entry.account,
      event: entry.kind,
      years: entry.years,
      text: said?.kind === 'text' ? said.text : null,
    };
  });
}

/**
 * One life cycle line in words. `viewer` is who reads: the depositor is "you" in their own lines, and
 * "the person who reported" to the referents.
 */
export function lifeText(
  line: LifeLine,
  viewer: 'depositor' | 'referent',
  nameOf: (account: string) => string
): string {
  const name = line.account === null ? '' : nameOf(line.account);
  const who = viewer === 'depositor';
  const years = line.years ?? 0;
  const scope = line.text ?? '';
  switch (line.event) {
    case 'take-charge':
      return m.vss_life_take_charge({ name });
    case 'close':
      return m.vss_life_close({ name, years });
    case 'reopen':
      return m.vss_life_reopen({ name });
    case 'extend-retention':
      return m.vss_life_extend({ name, years });
    case 'withdraw':
      return who ? m.vss_life_withdraw_you() : m.vss_life_withdraw();
    case 'erase-request':
      return who ? m.vss_life_erase_request_you() : m.vss_life_erase_request();
    case 'erase-cancel':
      return who ? m.vss_life_erase_cancel_you() : m.vss_life_erase_cancel();
    case 'consent':
      return who ? m.vss_life_consent_you({ scope }) : m.vss_life_consent({ scope });
    case 'consent-revoked':
      return who ? m.vss_life_consent_revoked_you() : m.vss_life_consent_revoked();
    case 'export':
      return m.vss_life_export({ name, scope });
  }
}

/** The state of a dossier in words, with its planned destruction when it is closed. */
export function stateText(
  view: CaseView,
  weeks: LifeWeeks | null,
  nameOf: (account: string) => string
): string {
  switch (view.state) {
    case 'received':
      return m.vss_state_received();
    case 'taken':
      return m.vss_state_taken({ name: view.by === null ? '' : nameOf(view.by) });
    case 'closed':
      return weeks?.destroyWeek
        ? m.vss_state_closed_until({ date: weekLabel(weeks.destroyWeek) })
        : m.vss_state_closed();
    case 'withdrawn':
      return m.vss_state_withdrawn();
  }
}

/** The line that says an erase is on its way, with the week it takes effect from, or null. */
export function eraseText(view: CaseView, weeks: LifeWeeks | null): string | null {
  if (!view.erasePending) return null;
  return weeks?.eraseDueWeek
    ? m.vss_state_erase_from({ date: weekLabel(weeks.eraseDueWeek) })
    : m.vss_state_erase_pending();
}
