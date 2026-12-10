/**
 * The send: it posts THE SAME text the export produces (one formatter), message contents reach it
 * only as `[N chars]`, and every way it can fail is a typed error the screen words.
 */
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { captureConsoleLine, discardAppLog } from './appLog';
import { buildAppLogExport } from './appLogExport';
import { AppLogSendError, sendAppLog } from './appLogSend';

const apiFetch = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
vi.mock('./apiFetch', () => ({ apiFetch: (u: string, i?: RequestInit) => apiFetch(u, i) }));
vi.mock('./apiUrl', () => ({ coreUrl: () => 'https://core.test' }));
vi.mock('./appVersion', () => ({
  getClientAppVersion: () => '1.10.0',
  currentUpdatePlatform: () => ({ android: true, ios: false, native: true }),
}));
vi.mock('./tabIdentity', () => ({ tabLogTag: () => '' }));
const download = vi.fn();
vi.mock('./fileDownload', () => ({ downloadDecryptedFile: (...a: unknown[]) => download(...a) }));

describe('sendAppLog', () => {
  beforeEach(() => {
    globalThis.indexedDB = new IDBFactory();
    apiFetch.mockReset();
    download.mockReset();
  });

  it('posts the export text, with message contents only as a length', async () => {
    captureConsoleLine('warn', ['[SEND] handleSendChat: text="hello my secret" jean@emse.fr']);
    apiFetch.mockResolvedValue(new Response('{"id":"x"}', { status: 201 }));
    // The export of the same log, captured BEFORE the send: the send logs its own line afterwards,
    // so a comparison made after it would differ by that line.
    const built = await buildAppLogExport();

    await sendAppLog();

    const [url, init] = apiFetch.mock.calls[0];
    expect(url).toBe('https://core.test/api/users/me/app-log');
    expect(init?.method).toBe('POST');
    const sent = JSON.parse(String(init?.body)) as {
      text: string;
      version: string;
      platform: string;
    };
    expect(sent.version).toBe('1.10.0');
    expect(sent.platform).toBe('android-app');
    expect(sent.text).not.toContain('hello my secret');
    expect(sent.text).not.toContain('jean@emse.fr');
    expect(sent.text).toMatch(/\[\d+ chars\]/);

    // The same function made the file: the export of the same log is byte-identical but for the clock.
    const strip = (t: string) =>
      t
        .split('\n')
        .filter((l) => !l.startsWith('# exported'))
        .join('\n');
    expect(strip(built.text)).toBe(strip(sent.text));
    discardAppLog();
  });

  it.each([
    [413, 'too_large'],
    [429, 'rate_limited'],
    [500, 'refused'],
    [403, 'refused'],
  ])('types a %i answer as %s', async (status, failure) => {
    apiFetch.mockResolvedValue(new Response('{}', { status }));
    const err = await sendAppLog().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppLogSendError);
    expect((err as InstanceType<typeof AppLogSendError>).failure).toBe(failure);
  });

  it('types a failure to reach the server as transport', async () => {
    apiFetch.mockRejectedValue(new TypeError('Failed to fetch'));
    const err = await sendAppLog().catch((e: unknown) => e);
    expect(err).toMatchObject({ failure: 'transport' });
  });
});
