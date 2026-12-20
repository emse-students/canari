/**
 * A BOUNDED iCalendar reader for the personal timetable (no dependency: none was installed). It runs
 * ON THE DEVICE (owner and lead, 2026-12-18): the server only relays the file, so a hostile file can
 * slow nothing but the device of the person who added it - and the work budget below proves it ends.
 *
 * It reads VEVENTs only and answers the events that fall inside one window, so nothing here is a
 * calendar database. Handled: line unfolding, quoted parameters, text escapes, UTC / floating /
 * `TZID` local times (IANA names through `Intl`, plus the few Windows names portals emit), all-day
 * events, `DTEND` / `DURATION`, `RRULE` (DAILY, WEEKLY, MONTHLY, YEARLY with INTERVAL, COUNT,
 * UNTIL, BYDAY with ordinals, BYMONTHDAY, BYMONTH, BYSETPOS), `EXDATE`, `RDATE`,
 * `RECURRENCE-ID` overrides and `STATUS:CANCELLED`.
 *
 * BOUNDS, because the input is a stranger's file: every cap below is a number in this file, an
 * event that breaks one is skipped or the expansion stops and the result says so (`truncated`,
 * `skipped`, `unsupported`), never a throw and never an unbounded loop. TERMINATION IS A PROOF, NOT
 * A TIMER: one file may spend at most {@link MAX_WORK} units, and a unit is a real inner iteration
 * (one per candidate date a rule generates, per list entry examined, per weekday position computed,
 * {@link INSTANT_COST} per wall-clock-to-instant conversion, one per list entry read), so the budget
 * bounds the work done and not a count of something cheaper than it. A series is fast-forwarded to
 * the window instead of walked from its first day (a COUNT series too, where the number of
 * occurrences skipped is a sum). The parse itself runs in a Web Worker (`icsParser.worker.ts`), so
 * even the full budget never holds the interface.
 *
 * Wall-time recurrences are expanded in the event's own zone and converted occurrence by
 * occurrence, so a lesson at 08:00 stays at 08:00 across a daylight-saving change.
 */

/** Occurrences returned for one file, whatever the window. */
export const MAX_OCCURRENCES = 4000;
/** Candidate dates one rule may generate before it is cut. */
const MAX_CANDIDATES_PER_RULE = 4000;
/**
 * Work units one file may spend in all (see the header). A unit is ONE inner iteration of the
 * expansion (a candidate date, a list entry examined, a weekday position computed); a wall-clock
 * to instant conversion, which runs `Intl` twice, is charged {@link INSTANT_COST} units. Every loop
 * that depends on the file charges its own iterations, so this number bounds the real work, not a
 * count of something cheaper than it.
 */
export const MAX_WORK = 400_000;
/** Units one wall-clock to instant conversion costs (two `Intl` formatter calls). */
export const INSTANT_COST = 10;
/** Largest INTERVAL a rule may carry: it keeps every generated date inside the range of a `Date`. */
const MAX_INTERVAL = 100_000;
/** Entries read from one list (BYDAY, BYMONTHDAY, EXDATE, RDATE, ...): the rest are ignored. */
const MAX_LIST = 400;
/** Properties kept per VEVENT; a content line over {@link MAX_LINE} characters is dropped. */
const MAX_PROPS_PER_EVENT = 200;
const MAX_LINE = 32_768;
/** VEVENTs read from one file; the rest are counted as skipped. */
const MAX_EVENTS = 5000;

const MAX_TITLE = 200;
const MAX_ROOM = 200;
const MAX_TEACHER = 200;
const MAX_DESCRIPTION = 2000;
const DAY_MS = 86_400_000;

/** The zone floating times and unknown zone names are read in: the schools' own. */
const DEFAULT_ZONE = 'Europe/Paris';

/**
 * The version of the `occ` derivation below. A change to how an occurrence is keyed changes every
 * session's identity at once; the personal layer reads this number and, when it differs from the one it
 * last saw, deletes nothing for the next two successful reads (`personalLayerSync.ts`).
 */
export const OCC_VERSION = 1;

/** One occurrence the window holds. Times are ISO instants, or `YYYY-MM-DD` for an all-day event. */
export interface TimetableEvent {
  uid: string;
  /**
   * Which occurrence of `uid` this is, for the member's personal layer: `''` for an event that does not
   * repeat (so a school moving it keeps the member's note), the occurrence's ORIGINAL instant for a
   * series (`t<ms>`, or `d<date>` all-day), and the RECURRENCE-ID's for a moved occurrence. The identity
   * `<link>|<uid>|<occ>` survives an ICS refresh (`personalLayer.ts`). `null` when the file gave no UID:
   * a parser-made id is no identity, so such a lesson cannot carry a personal change. The derivation is
   * versioned by {@link OCC_VERSION}.
   */
  occ: string | null;
  title: string;
  start: string;
  /** Exclusive for an all-day event (the ICS convention), an instant otherwise. */
  end: string;
  allDay: boolean;
  /** The `LOCATION`, only when the file gives one. */
  room: string | null;
  /** The `DESCRIPTION`, only when the file gives one. */
  description: string | null;
  /** The organiser or chair's name, only when the file gives one. Never derived. */
  teacher: string | null;
}

/** What {@link parseIcsEvents} answers. */
export interface ParsedIcs {
  events: TimetableEvent[];
  /** A cap was hit: later occurrences of the window may be missing. */
  truncated: boolean;
  /** Work units spent ({@link MAX_WORK} at most): the deterministic measure of the parse. */
  work: number;
  /** VEVENTs not read: malformed, without a start, past {@link MAX_EVENTS}. */
  skipped: number;
  /** Rule parts understood by no branch (BYWEEKNO, BYYEARDAY, ...): read without them. */
  unsupported: number;
}

/** What the caller chooses. */
export interface ParseOptions {
  from: Date;
  to: Date;
  defaultZone?: string;
  maxOccurrences?: number;
}

/**
 * The parameter names the parser reads. A file's own names never become property names: they are
 * looked up in this list and only the listed ones are copied, so a file cannot write a key of its choice.
 */
const PARAM_KEYS = ['TZID', 'VALUE', 'CN', 'ROLE'] as const;
type Params = Partial<Record<(typeof PARAM_KEYS)[number], string>>;

/** The rule parts the parser reads, by the same discipline as {@link PARAM_KEYS}. */
const RULE_KEYS = [
  'FREQ',
  'INTERVAL',
  'COUNT',
  'UNTIL',
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'BYSETPOS',
  'WKST',
  'BYWEEKNO',
  'BYYEARDAY',
  'BYHOUR',
  'BYMINUTE',
  'BYSECOND',
] as const;
type RuleParts = Partial<Record<(typeof RULE_KEYS)[number], string>>;

interface Prop {
  name: string;
  params: Params;
  value: string;
}

interface Local {
  y: number;
  mo: number;
  d: number;
  h: number;
  mi: number;
  s: number;
  /** True for a `Z` value. */
  utc: boolean;
  dateOnly: boolean;
  zone: string | null;
}

const WINDOWS_ZONES: Record<string, string> = {
  'romance standard time': 'Europe/Paris',
  'w. europe standard time': 'Europe/Berlin',
  'central europe standard time': 'Europe/Budapest',
  'central european standard time': 'Europe/Warsaw',
  'gmt standard time': 'Europe/London',
  'greenwich standard time': 'Atlantic/Reykjavik',
  utc: 'UTC',
  'eastern standard time': 'America/New_York',
  'pacific standard time': 'America/Los_Angeles',
};

const formatters = new Map<string, Intl.DateTimeFormat>();

let knownZones: Map<string, string> | null = null;

/**
 * The zone names a file may name: the runtime's own list plus the Windows names mapped above. A
 * name outside it is refused WITHOUT being cached, so an attacker's stream of invented `TZID`s
 * cannot grow memory (the cache only ever holds a hit, at most one entry per real zone).
 */
function zoneAllowlist(): Map<string, string> {
  if (knownZones) return knownZones;
  const names = new Map<string, string>([['utc', 'UTC']]);
  const supported = (Intl as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  if (typeof supported === 'function') {
    for (const name of supported('timeZone')) names.set(name.toLowerCase(), name);
  } else {
    // An old runtime lists nothing: the common zones of the schools' world stay readable.
    for (const name of ['Europe/Paris', 'Europe/London', 'Europe/Berlin', 'America/New_York'])
      names.set(name.toLowerCase(), name);
  }
  for (const target of Object.values(WINDOWS_ZONES)) names.set(target.toLowerCase(), target);
  knownZones = names;
  return names;
}

/** An `Intl` formatter for an ALLOWLISTED zone, or null for any other name. */
function formatterFor(zone: string): Intl.DateTimeFormat | null {
  const hit = formatters.get(zone);
  if (hit) return hit;
  if (!zoneAllowlist().has(zone.toLowerCase())) return null;
  try {
    const fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
    formatters.set(zone, fmt);
    return fmt;
  } catch {
    // Listed yet refused by the runtime: an answer (null), not cached, never reached twice in a loop.
    return null;
  }
}

/** The IANA zone a `TZID` stands for, or null when it is nothing known. */
export function resolveZone(tzid: string | undefined): string | null {
  if (!tzid || tzid.length > 64) return null;
  const cleaned = tzid.replace(/^\//, '').trim();
  const mapped = WINDOWS_ZONES[cleaned.toLowerCase()] ?? cleaned;
  const canonical = zoneAllowlist().get(mapped.toLowerCase());
  return canonical && formatterFor(canonical) ? canonical : null;
}

/** The zone's offset from UTC at an instant, in ms. */
function offsetMs(instant: number, zone: string): number {
  const fmt = formatterFor(zone);
  if (!fmt) return 0;
  const parts: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(instant))) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second
  );
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/** The instant a wall-clock reading denotes in `zone`. */
export function localToInstant(
  f: Pick<Local, 'y' | 'mo' | 'd' | 'h' | 'mi' | 's'>,
  zone: string
): number {
  const guess = Date.UTC(f.y, f.mo - 1, f.d, f.h, f.mi, f.s);
  if (zone === 'UTC') return guess;
  const first = guess - offsetMs(guess, zone);
  return guess - offsetMs(first, zone);
}

/** Splits one unfolded content line: `name;params:value`, quotes respected. */
function parseLine(line: string): Prop | null {
  let inQuote = false;
  let colon = -1;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i];
    if (c === '"') inQuote = !inQuote;
    else if (c === ':' && !inQuote) {
      colon = i;
      break;
    }
  }
  if (colon <= 0) return null;
  const head = line.slice(0, colon);
  const value = line.slice(colon + 1);
  const segments: string[] = [];
  let cur = '';
  inQuote = false;
  for (const c of head) {
    if (c === '"') inQuote = !inQuote;
    if (c === ';' && !inQuote) {
      segments.push(cur);
      cur = '';
    } else cur += c;
  }
  segments.push(cur);
  const seen = new Map<string, string>();
  for (const seg of segments.slice(1)) {
    const eq = seg.indexOf('=');
    if (eq > 0) seen.set(seg.slice(0, eq).toUpperCase(), seg.slice(eq + 1).replace(/^"|"$/g, ''));
  }
  const params: Params = {};
  for (const key of PARAM_KEYS) {
    const found = seen.get(key);
    if (found !== undefined) params[key] = found;
  }
  return { name: segments[0].toUpperCase(), params, value };
}

/** Undoes RFC 5545 text escaping. */
function unescapeText(value: string): string {
  return value.replace(/\\([nN,;\\])/g, (_m, c: string) => (c === 'n' || c === 'N' ? '\n' : c));
}

function clip(value: string, max: number): string {
  return value.length > max ? value.slice(0, max) : value;
}

/** A DATE or DATE-TIME value, or null when it is not one. */
function parseLocal(value: string, params: Params): Local | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/i.exec(value.trim());
  if (!m) return null;
  const dateOnly = m[4] === undefined || params.VALUE === 'DATE';
  const local: Local = {
    y: Number(m[1]),
    mo: Number(m[2]),
    d: Number(m[3]),
    h: dateOnly ? 0 : Number(m[4]),
    mi: dateOnly ? 0 : Number(m[5]),
    s: dateOnly ? 0 : Number(m[6] ?? 0),
    utc: m[7] !== undefined,
    dateOnly,
    zone: dateOnly || m[7] !== undefined ? null : resolveZone(params.TZID),
  };
  if (local.mo < 1 || local.mo > 12 || local.d < 1 || local.d > 31) return null;
  if (local.h > 23 || local.mi > 59 || local.s > 60) return null;
  return local;
}

function zoneOf(local: Local, fallback: string): string {
  if (local.utc) return 'UTC';
  return local.zone ?? fallback;
}

/** A DURATION value in ms (`P1D`, `PT1H30M`, `P2W`), or null. */
function parseDuration(value: string): number | null {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/i.exec(
    value.trim()
  );
  if (!m) return null;
  const n = (i: number): number => (m[i] ? Number(m[i]) : 0);
  const ms = (n(2) * 7 + n(3)) * DAY_MS + n(4) * 3_600_000 + n(5) * 60_000 + n(6) * 1000;
  return m[1] === '-' ? -ms : ms;
}

interface Rule {
  freq: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  interval: number;
  count: number | null;
  until: Local | null;
  byDay: { ord: number; dow: number }[];
  byMonthDay: number[];
  byMonth: number[];
  bySetPos: number[];
  wkst: number;
  unsupported: number;
}

const DOW: Record<string, number> = { SU: 0, MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6 };

/**
 * Reads a rule. Every BY* list is DEDUPLICATED and limited to the values that mean something (a
 * weekday ordinal beyond +-5 never exists in a month, a day of month is 1..31), so the size of the
 * lists a rule can carry has a small ceiling whatever the file says: 400 copies of `MO` are one `MO`.
 * A list that is present but holds no valid entry makes the whole rule unreadable (null: the
 * event is then read as the single occurrence it declares), never a rule that silently selects
 * everything or nothing.
 */
function parseRule(value: string): Rule | null {
  const named = new Map<string, string>();
  for (const piece of value.split(';', 40)) {
    const eq = piece.indexOf('=');
    if (eq > 0) named.set(piece.slice(0, eq).toUpperCase(), piece.slice(eq + 1));
  }
  const parts: RuleParts = {};
  for (const key of RULE_KEYS) {
    const found = named.get(key);
    if (found !== undefined) parts[key] = found;
  }
  const freq = parts.FREQ?.toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  let invalidList = false;
  const ints = (raw: string | undefined, valid: (n: number) => boolean): number[] => {
    if (raw === undefined) return [];
    const tokens = raw.split(',', MAX_LIST).filter((t) => t !== '');
    const kept = [
      ...new Set(
        tokens
          .map(Number)
          .filter((n) => Number.isInteger(n))
          .filter(valid)
      ),
    ];
    if (tokens.length > 0 && kept.length === 0) invalidList = true;
    return kept;
  };
  const byDay: Rule['byDay'] = [];
  const seenDay = new Set<string>();
  const dayTokens =
    parts.BYDAY === undefined
      ? []
      : parts.BYDAY.split(',', MAX_LIST).filter((t) => t.trim() !== '');
  for (const token of dayTokens) {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(token.trim());
    if (!m) continue;
    const ord = m[1] ? Number(m[1]) : 0;
    if (Math.abs(ord) > 5) continue;
    const dow = DOW[m[2].toUpperCase()];
    const key = `${ord}:${dow}`;
    if (seenDay.has(key)) continue;
    seenDay.add(key);
    byDay.push({ ord, dow });
  }
  if (dayTokens.length > 0 && byDay.length === 0) invalidList = true;
  const until = parts.UNTIL ? parseLocal(parts.UNTIL, {}) : null;
  const unsupported = (['BYWEEKNO', 'BYYEARDAY', 'BYHOUR', 'BYMINUTE', 'BYSECOND'] as const).filter(
    (k) => parts[k] !== undefined
  ).length;
  const byMonthDay = ints(parts.BYMONTHDAY, (n) => n !== 0 && n >= -31 && n <= 31);
  const byMonth = ints(parts.BYMONTH, (n) => n >= 1 && n <= 12);
  const bySetPos = ints(parts.BYSETPOS, (n) => n !== 0 && n >= -366 && n <= 366);
  if (invalidList) return null;
  return {
    freq,
    interval: Math.min(MAX_INTERVAL, Math.max(1, Number(parts.INTERVAL) || 1)),
    count: parts.COUNT !== undefined && Number(parts.COUNT) > 0 ? Number(parts.COUNT) : null,
    until,
    byDay,
    byMonthDay,
    byMonth,
    bySetPos,
    wkst: DOW[(parts.WKST ?? 'MO').toUpperCase()] ?? 1,
    unsupported,
  };
}

const dayNumber = (y: number, mo: number, d: number): number =>
  Math.floor(Date.UTC(y, mo - 1, d) / DAY_MS);
const fromDayNumber = (n: number): { y: number; mo: number; d: number } => {
  const dt = new Date(n * DAY_MS);
  return { y: dt.getUTCFullYear(), mo: dt.getUTCMonth() + 1, d: dt.getUTCDate() };
};
const dowOf = (n: number): number => (((n + 4) % 7) + 7) % 7;
const daysInMonth = (y: number, mo: number): number => new Date(Date.UTC(y, mo, 0)).getUTCDate();

/** Charges `units` of the file's work budget (throws once it is spent). */
type Charge = (units: number) => void;

/** One step of a rule: a selected day, or the start of a period that selected nothing. */
interface Candidate {
  day: number;
  hit: boolean;
}
const hit = (day: number): Candidate => ({ day, hit: true });
/** An empty period still carries its first day, so the caller can see the window's end pass. */
const miss = (day: number): Candidate => ({ day, hit: false });

/**
 * The days of one month a rule selects (BYDAY with ordinals, BYMONTHDAY, or the start's day).
 * A weekday's positions in the month are computed (at most five), never found by scanning the
 * month's days, and every entry examined is charged, so a list cannot cost more than it paid.
 */
function monthDays(rule: Rule, y: number, mo: number, startDay: number, charge: Charge): number[] {
  charge(1);
  const firstOfMonth = dayNumber(y, mo, 1);
  const last = daysInMonth(y, mo);
  const firstDow = dowOf(firstOfMonth);
  charge(rule.byMonthDay.length);
  const mdSet = new Set(rule.byMonthDay.map((md) => (md > 0 ? md : last + md + 1)));
  const picked = new Set<number>();
  if (rule.byDay.length > 0) {
    for (const { ord, dow } of rule.byDay) {
      const firstHit = 1 + ((dow - firstDow + 7) % 7);
      const count = firstHit <= last ? Math.floor((last - firstHit) / 7) + 1 : 0;
      charge(1 + (ord === 0 ? count : 0));
      if (ord === 0) {
        for (let k = 0; k < count; k += 1) picked.add(firstHit + 7 * k);
      } else {
        const nth = ord > 0 ? ord : count + ord + 1;
        if (nth >= 1 && nth <= count) picked.add(firstHit + 7 * (nth - 1));
      }
    }
    if (mdSet.size > 0) for (const d of picked) if (!mdSet.has(d)) picked.delete(d);
  } else if (mdSet.size > 0) {
    for (const d of mdSet) if (d >= 1 && d <= last) picked.add(d);
  } else if (fromDayNumber(startDay).d <= last) picked.add(fromDayNumber(startDay).d);
  charge(picked.size + rule.bySetPos.length);
  let days = [...picked].sort((a, b) => a - b).map((d) => firstOfMonth + d - 1);
  if (rule.bySetPos.length > 0) {
    const set = days;
    days = rule.bySetPos
      .map((p) => (p > 0 ? set[p - 1] : set[set.length + p]))
      .filter((d): d is number => d !== undefined)
      .sort((a, b) => a - b);
  }
  return days;
}

/**
 * How many candidates a COUNT rule has before `target`, when that is a sum and not a walk (DAILY
 * and WEEKLY rules whose only filters are the interval and the weekdays); null when only a walk
 * can tell. It is what lets a series of 100000 occurrences that began years ago start at the window
 * with its count intact, instead of being cut after 4000 steps.
 */
function candidatesBefore(rule: Rule, startDay: number, target: number): number | null {
  if (rule.byMonth.length > 0) return null;
  if (rule.freq === 'DAILY') {
    if (rule.byDay.length > 0 || rule.byMonthDay.length > 0) return null;
    return Math.floor((target - startDay) / rule.interval);
  }
  if (rule.freq === 'WEEKLY') {
    const weekStart = startDay - ((dowOf(startDay) - rule.wkst + 7) % 7);
    const dows = rule.byDay.length > 0 ? rule.byDay.map((b) => b.dow) : [dowOf(startDay)];
    const offsets = [...new Set(dows)].map((dow) => (dow - rule.wkst + 7) % 7);
    const weeks = Math.floor((target - weekStart) / (7 * rule.interval));
    if (weeks <= 0) return 0;
    // The first week's days before the start are generated and dropped: they are not occurrences.
    const beforeStart = offsets.filter((off) => weekStart + off < startDay).length;
    return weeks * offsets.length - beforeStart;
  }
  return null;
}

/**
 * The candidate days of a rule, ascending. A generator so the caller stops as soon as the window (or
 * a bound) is passed. `skipTo` fast-forwards a rule to the period that holds that day (aligned on the
 * rule's own interval), so a series that began in 1990 costs what a series that began last week
 * costs; the caller passes it for a COUNT rule only when {@link candidatesBefore} knows how many
 * candidates it jumps over. Everything the generator iterates is charged to `charge`.
 */
function* candidateDays(
  rule: Rule,
  startDay: number,
  skipTo: number | null,
  charge: Charge
): Generator<Candidate> {
  const start = fromDayNumber(startDay);
  const target = skipTo !== null && skipTo > startDay ? skipTo : null;
  if (rule.freq === 'DAILY') {
    let first = startDay;
    if (target !== null) first += Math.floor((target - startDay) / rule.interval) * rule.interval;
    for (let day = first; ; day += rule.interval) {
      const f = fromDayNumber(day);
      charge(rule.byMonth.length + rule.byDay.length + rule.byMonthDay.length);
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(f.mo)) {
        yield miss(day);
        continue;
      }
      if (rule.byDay.length > 0 && !rule.byDay.some((b) => b.dow === dowOf(day))) {
        yield miss(day);
        continue;
      }
      if (rule.byMonthDay.length > 0) {
        const last = daysInMonth(f.y, f.mo);
        if (!rule.byMonthDay.some((md) => (md > 0 ? md : last + md + 1) === f.d)) {
          yield miss(day);
          continue;
        }
      }
      yield hit(day);
    }
  } else if (rule.freq === 'WEEKLY') {
    const weekStart = startDay - ((dowOf(startDay) - rule.wkst + 7) % 7);
    const dows = rule.byDay.length > 0 ? rule.byDay.map((b) => b.dow) : [dowOf(startDay)];
    const offsets = [...new Set(dows)]
      .map((dow) => (dow - rule.wkst + 7) % 7)
      .sort((a, b) => a - b);
    let first = weekStart;
    if (target !== null) {
      first += Math.floor((target - weekStart) / (7 * rule.interval)) * 7 * rule.interval;
    }
    for (let week = first; ; week += 7 * rule.interval) {
      for (const off of offsets) {
        const day = week + off;
        charge(rule.byMonth.length);
        if (rule.byMonth.length > 0 && !rule.byMonth.includes(fromDayNumber(day).mo)) {
          yield miss(day);
          continue;
        }
        yield hit(day);
      }
    }
  } else if (rule.freq === 'MONTHLY') {
    let first = 0;
    if (target !== null) {
      const t = fromDayNumber(target);
      const gap = t.y * 12 + (t.mo - 1) - (start.y * 12 + (start.mo - 1));
      first = Math.floor(gap / rule.interval) * rule.interval;
    }
    for (let i = first; ; i += rule.interval) {
      const index = start.y * 12 + (start.mo - 1) + i;
      const y = Math.floor(index / 12);
      const mo = (index % 12) + 1;
      charge(rule.byMonth.length);
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(mo)) {
        yield miss(dayNumber(y, mo, 1));
        continue;
      }
      const days = monthDays(rule, y, mo, startDay, charge);
      if (days.length === 0) yield miss(dayNumber(y, mo, 1));
      for (const day of days) yield hit(day);
    }
  } else {
    const months = rule.byMonth.length > 0 ? [...rule.byMonth].sort((a, b) => a - b) : [start.mo];
    let first = 0;
    if (target !== null) {
      const gap = fromDayNumber(target).y - start.y;
      first = Math.floor(gap / rule.interval) * rule.interval;
    }
    for (let i = first; ; i += rule.interval) {
      for (const mo of months) {
        const days = monthDays(rule, start.y + i, mo, startDay, charge);
        if (days.length === 0) yield miss(dayNumber(start.y + i, mo, 1));
        for (const day of days) yield hit(day);
      }
    }
  }
}

interface RawEvent {
  props: Prop[];
}

/** Splits the text into VEVENTs' property lists, ignoring every other component and VALARMs. */
function readEvents(text: string): {
  events: RawEvent[];
  skipped: number;
  calendarZone: string | undefined;
} {
  const unfolded = text.replace(/^﻿/, '').replace(/\r?\n[ \t]/g, '');
  const events: RawEvent[] = [];
  let skipped = 0;
  let current: RawEvent | null = null;
  let nested = 0;
  let calendarZone: string | undefined;
  for (const raw of unfolded.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === '') continue;
    if (line.length > MAX_LINE) {
      skipped += 1;
      continue;
    }
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      if (current) skipped += 1;
      current = { props: [] };
      nested = 0;
      continue;
    }
    if (current === null) {
      // The calendar's own zone, read line by line (never by one regex over the whole text).
      if (calendarZone === undefined && upper.startsWith('X-WR-TIMEZONE')) {
        calendarZone = parseLine(line)?.value.trim();
      }
      continue;
    }
    if (upper === 'END:VEVENT') {
      if (events.length < MAX_EVENTS) events.push(current);
      else skipped += 1;
      current = null;
      continue;
    }
    if (upper.startsWith('BEGIN:')) {
      nested += 1;
      continue;
    }
    if (upper.startsWith('END:')) {
      nested = Math.max(0, nested - 1);
      continue;
    }
    if (nested > 0) continue;
    if (current.props.length >= MAX_PROPS_PER_EVENT) continue;
    const prop = parseLine(line);
    if (prop) current.props.push(prop);
  }
  if (current) skipped += 1;
  return { events, skipped, calendarZone };
}

const first = (props: Prop[], name: string): Prop | undefined => props.find((p) => p.name === name);

/** Spends `units` of the file's budget, or stops the expansion. */
function spend(ctx: Pick<Ctx, 'work'>, units = 1): void {
  ctx.work += units;
  if (ctx.work > MAX_WORK) throw new WorkBudgetExhausted();
}

/** A metered {@link localToInstant}: {@link INSTANT_COST} units per conversion. */
function toInstant(
  ctx: Pick<Ctx, 'work'>,
  f: Pick<Local, 'y' | 'mo' | 'd' | 'h' | 'mi' | 's'>,
  zone: string
): number {
  spend(ctx, INSTANT_COST);
  return localToInstant(f, zone);
}

/** A stable key for one occurrence: an instant, or the date for an all-day one. */
function occurrenceKey(ctx: Ctx, local: Local, zoneFallback: string): string {
  if (local.dateOnly) return `d${local.y}-${local.mo}-${local.d}`;
  return `t${toInstant(ctx, local, zoneOf(local, zoneFallback))}`;
}

/** Thrown when a file has spent its whole work budget: the expansion stops, the result says so. */
class WorkBudgetExhausted extends Error {}

interface Ctx {
  /** Work units spent so far; see {@link MAX_WORK}. */
  work: number;
  fromMs: number;
  toMs: number;
  zoneFallback: string;
  replaced: Set<string>;
  cap: number;
  result: ParsedIcs;
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * The events of `text` inside `[from, to)`, recurrences expanded and capped. Never throws on a
 * malformed file: a bad event is skipped and counted. `work` in the result is the budget spent,
 * so a test can assert a parse-work bound by COUNTING, never by a clock.
 */
export function parseIcsEvents(text: string, options: ParseOptions): ParsedIcs {
  const defaultZone = resolveZone(options.defaultZone) ?? DEFAULT_ZONE;
  const cap = Math.min(options.maxOccurrences ?? MAX_OCCURRENCES, MAX_OCCURRENCES);
  const { events: raws, skipped: unread, calendarZone: calendarRaw } = readEvents(text);
  const result: ParsedIcs = {
    events: [],
    truncated: false,
    skipped: unread,
    unsupported: 0,
    work: 0,
  };
  const calendarZone = resolveZone(calendarRaw);
  const zoneFallback = calendarZone ?? defaultZone;

  const ctx: Ctx = {
    work: 0,
    fromMs: options.from.getTime(),
    toMs: options.to.getTime(),
    zoneFallback,
    replaced: new Set<string>(),
    cap,
    result,
  };
  try {
    // Pass 1: the occurrences an override replaces, so the master does not also emit them.
    for (const raw of raws) {
      const rid = first(raw.props, 'RECURRENCE-ID');
      const uid = first(raw.props, 'UID')?.value.trim();
      if (!rid || !uid) continue;
      const local = parseLocal(rid.value, rid.params);
      if (local) ctx.replaced.add(`${uid}|${occurrenceKey(ctx, local, zoneFallback)}`);
    }
    for (const raw of raws) {
      if (result.events.length >= cap) {
        result.truncated = true;
        break;
      }
      try {
        expandEvent(raw, ctx);
      } catch (err) {
        if (err instanceof WorkBudgetExhausted) throw err;
        // A malformed event must not lose the others: it is counted (and the caller logs the count).
        result.skipped += 1;
      }
    }
  } catch (err) {
    if (!(err instanceof WorkBudgetExhausted)) throw err;
    // The budget is the proof of termination: what was read stays, and the result says it is partial.
    result.truncated = true;
  }
  result.work = ctx.work;
  result.events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return result;
}

/** The comma-separated values of every `name` property, at most {@link MAX_LIST} per property. */
function listValues(props: Prop[], name: string): { value: string; params: Prop['params'] }[] {
  const out: { value: string; params: Prop['params'] }[] = [];
  for (const p of props) {
    if (p.name !== name) continue;
    for (const value of p.value.split(',', MAX_LIST)) out.push({ value, params: p.params });
  }
  return out;
}

function expandEvent(raw: RawEvent, ctx: Ctx): void {
  const { props } = raw;
  spend(ctx);
  if (first(props, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') return;
  const dtstart = first(props, 'DTSTART');
  const start = dtstart ? parseLocal(dtstart.value, dtstart.params) : null;
  if (!start) {
    ctx.result.skipped += 1;
    return;
  }
  const zone = zoneOf(start, ctx.zoneFallback);
  const givenUid = first(props, 'UID')?.value.trim() || '';
  const uid = givenUid || `${start.y}${start.mo}${start.d}-${ctx.result.events.length}`;
  const isOverride = first(props, 'RECURRENCE-ID') !== undefined;

  // Length of one occurrence.
  let lengthMs: number;
  let lengthDays = 1;
  const dtend = first(props, 'DTEND');
  const end = dtend ? parseLocal(dtend.value, dtend.params) : null;
  const durationProp = first(props, 'DURATION');
  const duration = durationProp ? parseDuration(durationProp.value) : null;
  if (start.dateOnly) {
    if (end && end.dateOnly) {
      lengthDays = Math.max(
        1,
        dayNumber(end.y, end.mo, end.d) - dayNumber(start.y, start.mo, start.d)
      );
    } else if (duration !== null) lengthDays = Math.max(1, Math.round(duration / DAY_MS));
    lengthMs = lengthDays * DAY_MS;
  } else if (end && !end.dateOnly) {
    lengthMs = Math.max(
      0,
      toInstant(ctx, end, zoneOf(end, ctx.zoneFallback)) - toInstant(ctx, start, zone)
    );
  } else if (duration !== null) lengthMs = Math.max(0, duration);
  else lengthMs = 0;

  const title = clip(unescapeText(first(props, 'SUMMARY')?.value ?? '').trim(), MAX_TITLE);
  const roomRaw = unescapeText(first(props, 'LOCATION')?.value ?? '').trim();
  const descRaw = unescapeText(first(props, 'DESCRIPTION')?.value ?? '').trim();
  const organiser = first(props, 'ORGANIZER')?.params.CN;
  const chair = props.find((p) => p.name === 'ATTENDEE' && p.params.ROLE?.toUpperCase() === 'CHAIR')
    ?.params.CN;
  const teacherRaw = (organiser ?? chair ?? '').trim();
  const base = {
    uid,
    title: title || '-',
    room: roomRaw ? clip(roomRaw, MAX_ROOM) : null,
    description: descRaw ? clip(descRaw, MAX_DESCRIPTION) : null,
    teacher: teacherRaw ? clip(teacherRaw, MAX_TEACHER) : null,
    allDay: start.dateOnly,
  };

  const ridProp = first(props, 'RECURRENCE-ID');
  const ridLocal = ridProp ? parseLocal(ridProp.value, ridProp.params) : null;
  /**
   * The occurrence key the personal layer identifies a session by: the RECURRENCE-ID's for a moved
   * occurrence, this occurrence's own original instant inside a series, `''` for a single event.
   */
  const occOf = (own: string): string | null => {
    if (givenUid === '') return null;
    if (isOverride) return ridLocal ? occurrenceKey(ctx, ridLocal, ctx.zoneFallback) : own;
    return first(props, 'RRULE') || props.some((p) => p.name === 'RDATE') ? own : '';
  };

  /**
   * Adds one occurrence when it meets the window; false once the occurrence cap is reached. `at` is
   * the time of day (and zone) of an RDATE of its own; the rule's occurrences take the start's.
   */
  const emit = (day: number, at?: Local): boolean => {
    if (ctx.result.events.length >= ctx.cap) {
      ctx.result.truncated = true;
      return false;
    }
    const f = fromDayNumber(day);
    if (start.dateOnly) {
      const startMs = day * DAY_MS;
      const endMs = startMs + lengthDays * DAY_MS;
      if (endMs <= ctx.fromMs || startMs >= ctx.toMs) return true;
      ctx.result.events.push({
        ...base,
        occ: occOf(`d${f.y}-${f.mo}-${f.d}`),
        start: isoDate(startMs),
        end: isoDate(endMs),
      });
      return true;
    }
    const timed = at !== undefined && !at.dateOnly ? at : start;
    const startMs = toInstant(
      ctx,
      { ...f, h: timed.h, mi: timed.mi, s: timed.s },
      timed === start ? zone : zoneOf(timed, zone)
    );
    const endMs = startMs + lengthMs;
    if (endMs <= ctx.fromMs && !(lengthMs === 0 && startMs >= ctx.fromMs)) return true;
    if (startMs >= ctx.toMs) return true;
    ctx.result.events.push({
      ...base,
      occ: occOf(`t${startMs}`),
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
    });
    return true;
  };

  const startDay = dayNumber(start.y, start.mo, start.d);
  const ruleProp = isOverride ? undefined : first(props, 'RRULE');
  const rule = ruleProp ? parseRule(ruleProp.value) : null;
  if (ruleProp && !rule) ctx.result.unsupported += 1;

  // EXDATE removes an occurrence of the whole set, an RDATE one included. Floating values are
  // read in the event's own zone.
  const excluded = new Set<string>();
  if (!isOverride) {
    for (const { value, params } of listValues(props, 'EXDATE')) {
      spend(ctx);
      const local = parseLocal(value, params);
      if (local) excluded.add(occurrenceKey(ctx, local, zone));
    }
  }
  /** The keys of the occurrences already emitted, so an RDATE never repeats one. */
  const seen = new Set<string>();
  const keyOfDay = (day: number): string => {
    const f = fromDayNumber(day);
    return start.dateOnly
      ? `d${f.y}-${f.mo}-${f.d}`
      : `t${toInstant(ctx, { ...f, h: start.h, mi: start.mi, s: start.s }, zone)}`;
  };
  const skip = (day: number): boolean => {
    const key = keyOfDay(day);
    if (excluded.has(key) || ctx.replaced.has(`${uid}|${key}`)) return true;
    seen.add(key);
    return false;
  };

  /**
   * RDATE: single added occurrences, each at its own time, minus the EXDATEs and minus any
   * occurrence already emitted (an RDATE equal to DTSTART is the start, not a second lesson). A
   * PERIOD value is not read: it is counted unsupported. Same cap and budget as the rule.
   */
  const addRdates = (): void => {
    for (const { value, params } of listValues(props, 'RDATE')) {
      spend(ctx);
      if (params.VALUE?.toUpperCase() === 'PERIOD' || value.includes('/')) {
        ctx.result.unsupported += 1;
        continue;
      }
      const local = parseLocal(value, params);
      if (!local) continue;
      const key = start.dateOnly
        ? `d${local.y}-${local.mo}-${local.d}`
        : occurrenceKey(
            ctx,
            local.dateOnly
              ? { ...local, h: start.h, mi: start.mi, s: start.s, dateOnly: false }
              : local,
            zone
          );
      if (excluded.has(key) || seen.has(key) || ctx.replaced.has(`${uid}|${key}`)) continue;
      seen.add(key);
      if (!emit(dayNumber(local.y, local.mo, local.d), local)) return;
    }
  };

  if (!rule) {
    if (!emit(startDay)) return;
    if (!isOverride && props.some((p) => p.name === 'RDATE')) {
      seen.add(keyOfDay(startDay));
      addRdates();
    }
    return;
  }
  ctx.result.unsupported += rule.unsupported;

  // The last day worth generating: the window's end, one day of slack for zone offsets.
  const lastDay = Math.floor(ctx.toMs / DAY_MS) + 1;
  // A series is fast-forwarded to the day an occurrence still touching the window could start on: the
  // window's first day, minus two days of slack for zone offsets, minus the length of one occurrence.
  const target = Math.floor(ctx.fromMs / DAY_MS) - 2 - Math.ceil(lengthMs / DAY_MS);
  // The floating UNTIL of a rule is read in the event's own zone, as the standard has it.
  const untilLimit = rule.until
    ? rule.until.dateOnly
      ? dayNumber(rule.until.y, rule.until.mo, rule.until.d) * DAY_MS + DAY_MS - 1
      : toInstant(ctx, rule.until, zoneOf(rule.until, zone))
    : null;
  let produced = 0;
  let skipTo: number | null = null;
  let over = false;
  if (target > startDay) {
    if (untilLimit !== null && untilLimit < (target - 1) * DAY_MS) over = true;
    else if (rule.count === null) skipTo = target;
    else {
      const before = candidatesBefore(rule, startDay, target);
      if (before !== null) {
        skipTo = target;
        produced = before;
        if (before >= rule.count) over = true;
      }
    }
  }
  let steps = 0;
  let cut = false;
  if (!over) {
    const charge = (units: number): void => spend(ctx, units);
    for (const cand of candidateDays(rule, startDay, skipTo, charge)) {
      steps += 1;
      spend(ctx);
      if (steps > MAX_CANDIDATES_PER_RULE) {
        cut = true;
        break;
      }
      // Past the window's end nothing more can matter, whether this step selected a day or not.
      if (cand.day > lastDay) break;
      // A period that selected nothing only advances the step counter.
      if (!cand.hit) continue;
      const day = cand.day;
      if (day < startDay) continue;
      if (rule.count !== null && produced >= rule.count) break;
      if (untilLimit !== null) {
        const f = fromDayNumber(day);
        const occ = start.dateOnly
          ? day * DAY_MS
          : toInstant(ctx, { ...f, h: start.h, mi: start.mi, s: start.s }, zone);
        if (occ > untilLimit) break;
      }
      produced += 1;
      if (!skip(day)) {
        if (!emit(day)) return;
      }
    }
  }
  if (cut) ctx.result.truncated = true;
  addRdates();
}

/** How many zones the formatter cache holds: only real, allowlisted ones, so it has a ceiling. */
export function cachedZoneCount(): number {
  return formatters.size;
}
