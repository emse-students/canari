/**
 * THE PERSONAL TIMETABLE ("Calendrier", owner decisions of 2026-12-18; docs/wiki/timetable.md) - the
 * client of social-service's `/api/timetable` routes.
 *
 * A link is a bearer secret: the server never answers it back, only a masked form, so nothing here
 * can hold one except the text the person is typing. A read asks the server to RELAY the raw ICS
 * file of every link (it fetches under the SSRF guard and keeps nothing); THIS DEVICE parses it and
 * expands the recurrences for the window in a Web Worker (`icsParser.worker.ts`), so a hostile file
 * can slow only the device of the person who added it, and never the interface.
 */
import { socialRequest } from '$lib/posts/api';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import { m } from '$lib/paraglide/messages';
import { parseOffThread } from './icsParseClient';
import { contentId } from './fetchIdentity';
import type { ParseJobResult } from './icsParseJob';
import type { TimetableEvent } from './icsParser';

export type { TimetableEvent };

/** One link as the server shows it. */
export interface TimetableLinkView {
  id: string;
  name: string;
  color: string;
  hidden: boolean;
  /** `https://host/...`: recognisable, never usable. */
  maskedUrl: string;
}

/** The switch and the links. */
export interface TimetableAccount {
  enabled: boolean;
  links: TimetableLinkView[];
}

/** Why one link could not be read: the server's status, never a sentence. */
export type LinkReadStatus =
  | 'ok'
  | 'refused'
  | 'unreachable'
  | 'timeout'
  | 'bad_status'
  | 'not_ics'
  | 'too_large'
  | 'unavailable';

export interface LinkRead {
  linkId: string;
  status: LinkReadStatus;
  events: TimetableEvent[];
  truncated: boolean;
  /** The identity of the file this read parsed ({@link contentId}); absent when no file was read. */
  fetchId?: string;
  /** VEVENTs the parse could not read, and rule parts it did not understand: a read with any is partial. */
  skipped?: number;
  unsupported?: number;
}

export interface TimetableRead {
  from: string;
  to: string;
  links: LinkRead[];
}

export interface TestResult {
  status: LinkReadStatus;
  eventCount: number;
}

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/** The switch and the links of the signed-in account. */
export async function fetchTimetableAccount(): Promise<TimetableAccount> {
  const account = await socialRequest<TimetableAccount>('/api/timetable/settings');
  Log.d('timetable', `account read: enabled=${account.enabled}, ${account.links.length} link(s)`);
  return account;
}

/** Switches the section on or off. */
export function setTimetableEnabled(enabled: boolean): Promise<TimetableAccount> {
  Log.d('timetable', `switching ${enabled ? 'on' : 'off'}`);
  return socialRequest<TimetableAccount>('/api/timetable/settings', {
    method: 'PUT',
    headers: JSON_HEADERS,
    body: JSON.stringify({ enabled }),
  });
}

/** Adds a link; the server stores it encrypted. */
export function addTimetableLink(input: {
  name: string;
  url: string;
  color: string;
}): Promise<TimetableAccount> {
  Log.d('timetable', 'adding a link');
  return socialRequest<TimetableAccount>('/api/timetable/links', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(input),
  });
}

/** Renames, recolours, hides or shows one link. */
export function updateTimetableLink(
  id: string,
  patch: { name?: string; color?: string; hidden?: boolean }
): Promise<TimetableAccount> {
  Log.d('timetable', `updating link ${id}: ${Object.keys(patch).join(',')}`);
  return socialRequest<TimetableAccount>(`/api/timetable/links/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: JSON_HEADERS,
    body: JSON.stringify(patch),
  });
}

/** Removes one link. */
export function removeTimetableLink(id: string): Promise<TimetableAccount> {
  Log.d('timetable', `removing link ${id}`);
  return socialRequest<TimetableAccount>(`/api/timetable/links/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
}

/** "Tester": reads a saved link (`id`) or a pasted one (`url`) and says whether it is a calendar. */
export function testTimetableLink(target: { id: string } | { url: string }): Promise<TestResult> {
  Log.d('timetable', 'testing a link');
  return socialRequest<TestResult>('/api/timetable/links/test', {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(target),
  });
}

/** One link's relayed file, as the server answers it. */
interface Feed {
  linkId: string;
  status: LinkReadStatus;
  /** The raw ICS text, only when `status` is `ok`. */
  ics: string | null;
}

/** One relayed file's parse as the link's read; a link the server could not read is only its status. */
function readFeed(feed: Feed, parsedByLink: Map<string, ParseJobResult['parsed']>): LinkRead {
  const parsed = parsedByLink.get(feed.linkId);
  if (feed.status === 'ok' && (feed.ics === null || !parsed)) {
    // A file the server relayed and the device did not parse is not a calendar that is empty.
    Log.w('timetable', `link ${feed.linkId}: the relayed file has no parse result`);
    return { linkId: feed.linkId, status: 'unavailable', events: [], truncated: false };
  }
  if (feed.status !== 'ok' || feed.ics === null || !parsed) {
    return { linkId: feed.linkId, status: feed.status, events: [], truncated: false };
  }
  if (parsed.skipped > 0 || parsed.unsupported > 0 || parsed.truncated) {
    Log.w(
      'timetable',
      `link ${feed.linkId} parsed with skipped=${parsed.skipped} unsupported=${parsed.unsupported} truncated=${parsed.truncated} work=${parsed.work}`
    );
  }
  return {
    linkId: feed.linkId,
    status: 'ok',
    events: parsed.events,
    truncated: parsed.truncated,
    fetchId: contentId(feed.ics),
    skipped: parsed.skipped,
    unsupported: parsed.unsupported,
  };
}

/**
 * The lessons of every link between two instants: the files are relayed now by the server (kept
 * nowhere) and parsed here, in a worker.
 */
export async function fetchTimetableEvents(
  from: Date,
  to: Date,
  signal?: AbortSignal
): Promise<TimetableRead> {
  const feeds = await socialRequest<{ links: Feed[] }>('/api/timetable/feeds');
  const files = feeds.links.flatMap((feed) =>
    feed.status === 'ok' && feed.ics !== null ? [{ linkId: feed.linkId, ics: feed.ics }] : []
  );
  const parsed = new Map<string, ParseJobResult['parsed']>();
  if (files.length > 0) {
    const results = await parseOffThread(
      { files, from: from.getTime(), to: to.getTime() },
      undefined,
      signal
    );
    for (const result of results) parsed.set(result.linkId, result.parsed);
  }
  const links = feeds.links.map((feed) => readFeed(feed, parsed));
  Log.d('timetable', `feeds read: ${links.map((l) => `${l.status}:${l.events.length}`).join(' ')}`);
  return { from: from.toISOString(), to: to.toISOString(), links };
}

/** The sentence for a link's read status, by Paraglide. `ok` has none. */
export function linkStatusText(status: LinkReadStatus): string {
  switch (status) {
    case 'ok':
      return '';
    case 'refused':
      return m.timetable_status_refused();
    case 'timeout':
      return m.timetable_status_timeout();
    case 'not_ics':
      return m.timetable_status_not_ics();
    case 'too_large':
      return m.timetable_status_too_large();
    case 'bad_status':
      return m.timetable_status_bad_status();
    case 'unavailable':
      return m.timetable_status_unavailable();
    default:
      return m.timetable_status_unreachable();
  }
}

/** The sentence for a refused write, from the server's code (never its message). */
export function timetableErrorText(err: unknown): string {
  if (err instanceof ApiRefusalError) {
    switch (err.code) {
      case 'TIMETABLE_NAME_INVALID':
        return m.timetable_error_name();
      case 'TIMETABLE_COLOR_INVALID':
        return m.timetable_error_color();
      case 'TIMETABLE_URL_INVALID':
        return m.timetable_error_url();
      case 'TIMETABLE_URL_REFUSED':
        return m.timetable_error_url_refused();
      case 'TIMETABLE_TOO_MANY_LINKS':
        return m.timetable_error_too_many();
      case 'TIMETABLE_UNAVAILABLE':
        return m.timetable_error_unavailable();
      case 'TIMETABLE_OFF':
        return m.timetable_error_off();
      default:
        break;
    }
    if (err.status === 429) return m.timetable_error_rate();
  }
  return m.timetable_error_generic();
}
