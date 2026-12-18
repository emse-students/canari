/**
 * A BOUNDED iCalendar reader for the personal timetable (no dependency: none was installed).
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
 * `skipped`, `unsupported`), never a throw and never an unbounded loop.
 *
 * Wall-time recurrences are expanded in the event's own zone and converted occurrence by
 * occurrence, so a lesson at 08:00 stays at 08:00 across a daylight-saving change.
 */

/** Occurrences returned for one file, whatever the window. */
export const MAX_OCCURRENCES = 4000;
/** Candidate dates one rule may generate before it is cut: ten years of a daily rule. */
export const MAX_CANDIDATES_PER_RULE = 4000;
/** VEVENTs read from one file; the rest are counted as skipped. */
export const MAX_EVENTS = 5000;
/** The widest window a caller may ask for, in days. */
export const MAX_WINDOW_DAYS = 400;

const MAX_TITLE = 200;
const MAX_ROOM = 200;
const MAX_TEACHER = 200;
const MAX_DESCRIPTION = 2000;
const DAY_MS = 86_400_000;

/** The zone floating times and unknown zone names are read in: the schools' own. */
export const DEFAULT_ZONE = 'Europe/Paris';

/** One occurrence the window holds. Times are ISO instants, or `YYYY-MM-DD` for an all-day event. */
export interface TimetableEvent {
  uid: string;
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

interface Prop {
  name: string;
  params: Record<string, string>;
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

const formatters = new Map<string, Intl.DateTimeFormat | null>();

/** An `Intl` formatter for the zone, or null when the runtime does not know the name. */
function formatterFor(zone: string): Intl.DateTimeFormat | null {
  if (formatters.has(zone)) return formatters.get(zone) ?? null;
  let fmt: Intl.DateTimeFormat | null = null;
  try {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    });
  } catch {
    // An unknown zone name is an answer (null), not a failure: the caller falls back to a default.
    fmt = null;
  }
  formatters.set(zone, fmt);
  return fmt;
}

/** The IANA zone a `TZID` stands for, or null when it is nothing known. */
export function resolveZone(tzid: string | undefined): string | null {
  if (!tzid) return null;
  const cleaned = tzid.replace(/^\//, '').trim();
  const mapped = WINDOWS_ZONES[cleaned.toLowerCase()] ?? cleaned;
  return formatterFor(mapped) ? mapped : null;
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
  const params: Record<string, string> = {};
  for (const seg of segments.slice(1)) {
    const eq = seg.indexOf('=');
    if (eq > 0) params[seg.slice(0, eq).toUpperCase()] = seg.slice(eq + 1).replace(/^"|"$/g, '');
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
function parseLocal(value: string, params: Record<string, string>): Local | null {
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

function parseRule(value: string): Rule | null {
  const parts: Record<string, string> = {};
  for (const piece of value.split(';')) {
    const eq = piece.indexOf('=');
    if (eq > 0) parts[piece.slice(0, eq).toUpperCase()] = piece.slice(eq + 1);
  }
  const freq = parts.FREQ?.toUpperCase();
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;
  const ints = (raw: string | undefined): number[] =>
    (raw ?? '')
      .split(',')
      .filter((s) => s !== '')
      .map(Number)
      .filter((n) => Number.isInteger(n));
  const byDay: Rule['byDay'] = [];
  for (const token of (parts.BYDAY ?? '').split(',')) {
    const m = /^([+-]?\d{1,2})?(SU|MO|TU|WE|TH|FR|SA)$/i.exec(token.trim());
    if (m) byDay.push({ ord: m[1] ? Number(m[1]) : 0, dow: DOW[m[2].toUpperCase()] });
  }
  const until = parts.UNTIL ? parseLocal(parts.UNTIL, {}) : null;
  const unsupported = ['BYWEEKNO', 'BYYEARDAY', 'BYHOUR', 'BYMINUTE', 'BYSECOND'].filter(
    (k) => parts[k] !== undefined
  ).length;
  return {
    freq,
    interval: Math.max(1, Number(parts.INTERVAL) || 1),
    count: parts.COUNT !== undefined && Number(parts.COUNT) > 0 ? Number(parts.COUNT) : null,
    until,
    byDay,
    byMonthDay: ints(parts.BYMONTHDAY),
    byMonth: ints(parts.BYMONTH).filter((n) => n >= 1 && n <= 12),
    bySetPos: ints(parts.BYSETPOS),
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

/** The days of one month a rule selects (BYDAY with ordinals, BYMONTHDAY, or the start's day). */
function monthDays(rule: Rule, y: number, mo: number, startDay: number): number[] {
  const last = daysInMonth(y, mo);
  const mdSet = new Set(rule.byMonthDay.map((md) => (md > 0 ? md : last + md + 1)));
  const picked = new Set<number>();
  if (rule.byDay.length > 0) {
    for (const { ord, dow } of rule.byDay) {
      const all: number[] = [];
      for (let d = 1; d <= last; d += 1) if (dowOf(dayNumber(y, mo, d)) === dow) all.push(d);
      if (ord === 0) all.forEach((d) => picked.add(d));
      else {
        const d = ord > 0 ? all[ord - 1] : all[all.length + ord];
        if (d !== undefined) picked.add(d);
      }
    }
    if (mdSet.size > 0) for (const d of picked) if (!mdSet.has(d)) picked.delete(d);
  } else if (mdSet.size > 0) {
    for (const d of mdSet) if (d >= 1 && d <= last) picked.add(d);
  } else if (fromDayNumber(startDay).d <= last) picked.add(fromDayNumber(startDay).d);
  let days = [...picked].sort((a, b) => a - b).map((d) => dayNumber(y, mo, d));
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
 * The candidate day numbers of a rule, ascending, from the series' own first day. A generator so
 * the caller stops as soon as the window (or a bound) is passed.
 */
function* candidateDays(rule: Rule, startDay: number): Generator<number> {
  const start = fromDayNumber(startDay);
  if (rule.freq === 'DAILY') {
    for (let day = startDay; ; day += rule.interval) {
      const f = fromDayNumber(day);
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(f.mo)) {
        yield -1;
        continue;
      }
      if (rule.byDay.length > 0 && !rule.byDay.some((b) => b.dow === dowOf(day))) {
        yield -1;
        continue;
      }
      if (rule.byMonthDay.length > 0) {
        const last = daysInMonth(f.y, f.mo);
        if (!rule.byMonthDay.some((md) => (md > 0 ? md : last + md + 1) === f.d)) {
          yield -1;
          continue;
        }
      }
      yield day;
    }
  } else if (rule.freq === 'WEEKLY') {
    const weekStart = startDay - ((dowOf(startDay) - rule.wkst + 7) % 7);
    const dows = rule.byDay.length > 0 ? rule.byDay.map((b) => b.dow) : [dowOf(startDay)];
    const offsets = [...new Set(dows)]
      .map((dow) => (dow - rule.wkst + 7) % 7)
      .sort((a, b) => a - b);
    for (let week = weekStart; ; week += 7 * rule.interval) {
      for (const off of offsets) {
        const day = week + off;
        if (rule.byMonth.length > 0 && !rule.byMonth.includes(fromDayNumber(day).mo)) {
          yield -1;
          continue;
        }
        yield day;
      }
    }
  } else if (rule.freq === 'MONTHLY') {
    for (let i = 0; ; i += rule.interval) {
      const index = start.y * 12 + (start.mo - 1) + i;
      const y = Math.floor(index / 12);
      const mo = (index % 12) + 1;
      if (rule.byMonth.length > 0 && !rule.byMonth.includes(mo)) {
        yield -1;
        continue;
      }
      const days = monthDays(rule, y, mo, startDay);
      if (days.length === 0) yield -1;
      yield* days;
    }
  } else {
    const months = rule.byMonth.length > 0 ? [...rule.byMonth].sort((a, b) => a - b) : [start.mo];
    for (let i = 0; ; i += rule.interval) {
      for (const mo of months) {
        const days = monthDays(rule, start.y + i, mo, startDay);
        if (days.length === 0) yield -1;
        yield* days;
      }
    }
  }
}

interface RawEvent {
  props: Prop[];
}

/** Splits the text into VEVENTs' property lists, ignoring every other component and VALARMs. */
function readEvents(text: string): { events: RawEvent[]; skipped: number } {
  const unfolded = text.replace(/^﻿/, '').replace(/\r?\n[ \t]/g, '');
  const events: RawEvent[] = [];
  let skipped = 0;
  let current: RawEvent | null = null;
  let nested = 0;
  for (const raw of unfolded.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (line === '') continue;
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VEVENT') {
      if (current) skipped += 1;
      current = { props: [] };
      nested = 0;
      continue;
    }
    if (current === null) continue;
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
    const prop = parseLine(line);
    if (prop) current.props.push(prop);
  }
  if (current) skipped += 1;
  return { events, skipped };
}

const first = (props: Prop[], name: string): Prop | undefined => props.find((p) => p.name === name);

/** A stable key for one occurrence: an instant, or the date for an all-day one. */
function occurrenceKey(local: Local, zoneFallback: string): string {
  if (local.dateOnly) return `d${local.y}-${local.mo}-${local.d}`;
  return `t${localToInstant(local, zoneOf(local, zoneFallback))}`;
}

interface Ctx {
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
 * malformed file: a bad event is skipped and counted.
 */
export function parseIcsEvents(text: string, options: ParseOptions): ParsedIcs {
  const defaultZone = resolveZone(options.defaultZone) ?? DEFAULT_ZONE;
  const cap = Math.min(options.maxOccurrences ?? MAX_OCCURRENCES, MAX_OCCURRENCES);
  const { events: raws, skipped: unread } = readEvents(text);
  const result: ParsedIcs = { events: [], truncated: false, skipped: unread, unsupported: 0 };
  const calendarZone = resolveZone(/^X-WR-TIMEZONE[^:]*:(.+)$/im.exec(text)?.[1]?.trim());
  const zoneFallback = calendarZone ?? defaultZone;

  // Pass 1: the occurrences an override replaces, so the master does not also emit them.
  const replaced = new Set<string>();
  for (const raw of raws) {
    const rid = first(raw.props, 'RECURRENCE-ID');
    const uid = first(raw.props, 'UID')?.value.trim();
    if (!rid || !uid) continue;
    const local = parseLocal(rid.value, rid.params);
    if (local) replaced.add(`${uid}|${occurrenceKey(local, zoneFallback)}`);
  }

  const ctx: Ctx = {
    fromMs: options.from.getTime(),
    toMs: options.to.getTime(),
    zoneFallback,
    replaced,
    cap,
    result,
  };
  for (const raw of raws) {
    if (result.events.length >= cap) {
      result.truncated = true;
      break;
    }
    try {
      expandEvent(raw, ctx);
    } catch {
      // A malformed event must not lose the others: it is counted (and the service logs the count).
      result.skipped += 1;
    }
  }
  result.events.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
  return result;
}

function expandEvent(raw: RawEvent, ctx: Ctx): void {
  const { props } = raw;
  if (first(props, 'STATUS')?.value.trim().toUpperCase() === 'CANCELLED') return;
  const dtstart = first(props, 'DTSTART');
  const start = dtstart ? parseLocal(dtstart.value, dtstart.params) : null;
  if (!start) {
    ctx.result.skipped += 1;
    return;
  }
  const zone = zoneOf(start, ctx.zoneFallback);
  const uid =
    first(props, 'UID')?.value.trim() ||
    `${start.y}${start.mo}${start.d}-${ctx.result.events.length}`;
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
      localToInstant(end, zoneOf(end, ctx.zoneFallback)) - localToInstant(start, zone)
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

  const emit = (day: number): void => {
    const f = fromDayNumber(day);
    if (start.dateOnly) {
      const startMs = day * DAY_MS;
      const endMs = startMs + lengthDays * DAY_MS;
      if (endMs <= ctx.fromMs || startMs >= ctx.toMs) return;
      ctx.result.events.push({ ...base, start: isoDate(startMs), end: isoDate(endMs) });
      return;
    }
    const startMs = localToInstant({ ...f, h: start.h, mi: start.mi, s: start.s }, zone);
    const endMs = startMs + lengthMs;
    if (endMs <= ctx.fromMs && !(lengthMs === 0 && startMs >= ctx.fromMs)) return;
    if (startMs >= ctx.toMs) return;
    ctx.result.events.push({
      ...base,
      start: new Date(startMs).toISOString(),
      end: new Date(endMs).toISOString(),
    });
  };

  const startDay = dayNumber(start.y, start.mo, start.d);
  const ruleProp = isOverride ? undefined : first(props, 'RRULE');
  const rule = ruleProp ? parseRule(ruleProp.value) : null;
  if (ruleProp && !rule) ctx.result.unsupported += 1;
  if (!rule) {
    emit(startDay);
    return;
  }
  ctx.result.unsupported += rule.unsupported;

  const excluded = new Set<string>();
  for (const p of props) {
    if (p.name !== 'EXDATE') continue;
    for (const v of p.value.split(',')) {
      const local = parseLocal(v, p.params);
      if (local) excluded.add(occurrenceKey(local, ctx.zoneFallback));
    }
  }
  const skip = (day: number): boolean => {
    const f = fromDayNumber(day);
    const key = start.dateOnly
      ? `d${f.y}-${f.mo}-${f.d}`
      : `t${localToInstant({ ...f, h: start.h, mi: start.mi, s: start.s }, zone)}`;
    return excluded.has(key) || ctx.replaced.has(`${uid}|${key}`);
  };

  // The last day worth generating: the window's end, one day of slack for zone offsets.
  const lastDay = Math.floor(ctx.toMs / DAY_MS) + 1;
  let produced = 0;
  let steps = 0;
  let cut = false;
  for (const day of candidateDays(rule, startDay)) {
    steps += 1;
    if (steps > MAX_CANDIDATES_PER_RULE) {
      cut = true;
      break;
    }
    // -1 marks a period that selected nothing: it only advances the step counter.
    if (day === -1) continue;
    if (day > lastDay) break;
    if (day < startDay) continue;
    if (rule.count !== null && produced >= rule.count) break;
    if (rule.until) {
      const f = fromDayNumber(day);
      const occ = start.dateOnly
        ? day * DAY_MS
        : localToInstant({ ...f, h: start.h, mi: start.mi, s: start.s }, zone);
      const lim = rule.until.dateOnly
        ? dayNumber(rule.until.y, rule.until.mo, rule.until.d) * DAY_MS + DAY_MS - 1
        : localToInstant(rule.until, zoneOf(rule.until, ctx.zoneFallback));
      if (occ > lim) break;
    }
    produced += 1;
    if (!skip(day)) emit(day);
    if (ctx.result.events.length >= ctx.cap) {
      ctx.result.truncated = true;
      return;
    }
  }
  if (cut) ctx.result.truncated = true;

  // RDATE: single added occurrences, outside the rule.
  for (const p of props) {
    if (p.name !== 'RDATE') continue;
    for (const v of p.value.split(',')) {
      const local = parseLocal(v, p.params);
      if (local) emit(dayNumber(local.y, local.mo, local.d));
    }
  }
}
