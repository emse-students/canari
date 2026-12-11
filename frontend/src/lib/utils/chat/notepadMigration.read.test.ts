import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch }));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => 'http://core' }));

import { readNotepadForMove } from './notepadMigration';

/**
 * A brand-new device must learn "no notepad held" from a 200 answer, never from the 410 of
 * `me/notes`, which a browser files as a console error on every new device.
 */
const json = (status: number, body: unknown) =>
  ({ status, ok: status >= 200 && status < 300, json: async () => body }) as unknown as Response;

describe('readNotepadForMove', () => {
  beforeEach(() => apiFetch.mockReset());

  it('asks the held fact first and never reads me/notes when none is held', async () => {
    apiFetch.mockResolvedValueOnce(json(200, { held: false }));
    await expect(readNotepadForMove()).resolves.toEqual({ kind: 'moved' });
    expect(apiFetch).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0][0]).toBe('http://core/api/users/me/notepad-held');
  });

  it('reads the legacy plaintext when the fact says one is held', async () => {
    apiFetch
      .mockResolvedValueOnce(json(200, { held: true }))
      .mockResolvedValueOnce(json(200, { ciphertext: '', legacyNotes: 'old note' }));
    const read = await readNotepadForMove();
    expect(read).toMatchObject({ kind: 'held', text: 'old note' });
    expect(apiFetch.mock.calls[1][0]).toBe('http://core/api/users/me/notes');
  });

  it('still reads a notepad moved between the check and the read as moved', async () => {
    apiFetch
      .mockResolvedValueOnce(json(200, { held: true }))
      .mockResolvedValueOnce(json(410, { code: 'NOTEPAD_MOVED' }));
    await expect(readNotepadForMove()).resolves.toEqual({ kind: 'moved' });
  });

  it('throws on a failed fact rather than deciding on it', async () => {
    apiFetch.mockResolvedValueOnce(json(500, {}));
    await expect(readNotepadForMove()).rejects.toThrow('held-check answered 500');
  });
});
