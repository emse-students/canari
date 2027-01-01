/**
 * THE DEPOSITOR'S CHANNEL: the one way this app talks to `/api/public/vss/`.
 *
 * IT CARRIES NOTHING THAT SAYS WHO ASKS, and that is why it is not `apiFetch`: no token, no cookie, no
 * header of ours, no referer, nothing kept in a cache - a signed-in member files through here like
 * somebody with no account (docs/wiki/protocols/vss-dossiers-anonymous-path.md, "The anonymous path"). On a phone every
 * call goes through the HTTP plugin, which opens a client per request: no connection is shared
 * with the signed-in traffic, where the WebView would reuse one.
 *
 * NOTHING HERE WRITES ABOVE DEBUG. The in-app log keeps the rest and its owner may hand it to
 * somebody; a line saying a report was filed would travel with it.
 */
import type { LifeWeeks } from './lifecycle';
import type { VssCode } from '$lib/wasm/mls_wasm.js';
import { socialUrl } from '$lib/utils/apiUrl';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { Log } from '$lib/utils/Log';
import {
  bodyByteLength,
  classOfMethod,
  deadlineFor,
  fetchUnderDeadline,
} from '$lib/utils/requestDeadline';
import { isTauriRuntime } from '$lib/utils/tauriRuntime';
import { conformPluginFetch } from '$lib/utils/transportFailure';

/** A scheme as the list shows it. Its name and its flag are judged again from its signed chain. */
export interface SchemeRow {
  id: string;
  name: string;
  demonstration: boolean;
}

/** One page of a log: `length` says how long the whole of it is. */
interface LogPage {
  dispositif: string;
  id: string;
  entries: string[];
  length: number;
  /** The weeks the server keeps for the dossier: they only draw a date (`lifecycle.ts`). */
  life?: LifeWeeks;
}

/** What a follow-up code gives the server: in the body, never in an address. */
export interface DepositorAccess {
  locator: string;
  token: string;
}

/** What a code gives the server. */
export const accessOf = (code: VssCode): DepositorAccess => ({
  locator: code.locator(),
  token: code.access_token(),
});

async function transport(): Promise<typeof fetch> {
  if (!isTauriRuntime()) return (input, init) => fetch(input, init);
  const plugin = await import('@tauri-apps/plugin-http');
  return conformPluginFetch(plugin.fetch as typeof fetch);
}

async function call(path: string, body?: unknown): Promise<Response> {
  const method = body === undefined ? 'GET' : 'POST';
  Log.d('VSS', `anonymous ${method}`);
  const init: RequestInit = {
    method,
    credentials: 'omit',
    cache: 'no-store',
    referrerPolicy: 'no-referrer',
    ...(body === undefined
      ? {}
      : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  };
  const kind = classOfMethod(method);
  const res = await fetchUnderDeadline(
    await transport(),
    `${socialUrl()}/api/public/vss/${path}`,
    init,
    kind,
    deadlineFor(kind, bodyByteLength(init.body))
  );
  if (!res.ok) throw await refusalFromResponse(res, 'The reporting scheme refused');
  return res;
}

/** The schemes open to deposits. A 404 says the feature is closed on this estate. */
export async function listSchemes(): Promise<SchemeRow[]> {
  return (await call('dispositifs')).json();
}

/** A scheme's signed chain, and the document it publishes. */
export async function readScheme(
  id: string
): Promise<{ id: string; chain: string[]; document: string | null }> {
  return (await call(`dispositifs/${encodeURIComponent(id)}`)).json();
}

/** A document published in the past: a dossier keeps the one it was filed under. */
export async function readDocument(id: string, hash: string): Promise<string> {
  const path = `dispositifs/${encodeURIComponent(id)}/documents/${encodeURIComponent(hash)}`;
  const answer: { content: string } = await (await call(path)).json();
  return answer.content;
}

/** What filing this very report costs. */
export async function askChallenge(
  id: string,
  openHash: string
): Promise<{ challenge: string; bits: number }> {
  return (await call(`dispositifs/${encodeURIComponent(id)}/challenge`, { openHash })).json();
}

/** Files a report. The same one sent twice is filed once. */
export async function fileEntry(
  id: string,
  deposit: { entry: string; challenge: string; nonce: string }
): Promise<void> {
  await call(`dispositifs/${encodeURIComponent(id)}/dossiers`, deposit);
}

/** The whole of one's own log from entry `from`, page after page, with the length the server gives it. */
export async function readLog(
  access: DepositorAccess,
  from = 0
): Promise<Omit<LogPage, 'life'> & { life?: LifeWeeks | null }> {
  const entries: string[] = [];
  for (;;) {
    const at = from + entries.length;
    const page: LogPage = await (await call('dossier/read', { ...access, from: at })).json();
    entries.push(...page.entries);
    // An empty page ends it too: a server naming a length it never serves would hold us here.
    if (page.entries.length === 0 || from + entries.length >= page.length) {
      return {
        dispositif: page.dispositif,
        id: page.id,
        entries,
        // The length as the LAST page announced it: what the tail watch compares with what was seen.
        length: page.length,
        life: page.life ?? null,
      };
    }
  }
}

/** Adds an entry to one's own log. */
export async function appendEntry(access: DepositorAccess, entry: string): Promise<void> {
  await call('dossier/entries', { ...access, entry });
}

/** The chunks one's own dossier holds of each file (`attachments.ts`). */
export async function heldBlobs(
  access: DepositorAccess
): Promise<{ blob: string; count: number; held: number[] }[]> {
  return (await call('dossier/blobs', access)).json();
}

/** Sends one chunk of a file of one's own report. */
export async function putBlobChunk(
  access: DepositorAccess,
  chunk: { blob: string; count: number; index: number; data: string }
): Promise<void> {
  await call('dossier/blobs/put', { ...access, ...chunk });
}

/** Reads one chunk of a file of one's own report, as base64. */
export async function readBlobChunk(
  access: DepositorAccess,
  blob: string,
  index: number
): Promise<string> {
  const answer: { data: string } = await (
    await call('dossier/blobs/get', { ...access, blob, index })
  ).json();
  return answer.data;
}
