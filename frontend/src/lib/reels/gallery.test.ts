// @vitest-environment happy-dom
/**
 * The staged save: the video crosses the IPC in offset-tagged base64 chunks that reassemble to the
 * same bytes, the platform's answer is an outcome, and a failure before the import discards the
 * staged copy. `invoke` is a stand-in that plays the Rust side.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
vi.mock('$lib/utils/appVersion', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/appVersion')>()),
  isMobileTauriRuntime: () => true,
}));

const {
  GALLERY_CHUNK_BYTES,
  GalleryError,
  openDownload,
  saveStagedDocumentAs,
  saveVideoToGallery,
  takeSaveOutcome,
} = await import('./gallery');

afterEach(() => invoke.mockReset());

/**
 * Plays the Rust side: stages chunks, then answers the import with `status`. The chunks are kept as
 * decoded buffers (Node's `Buffer`), and the test compares them with `Buffer.equals`. A per-byte
 * array and `toEqual` over 1.5 MB took longer than the test timeout on a loaded machine
 * (2026-10-02).
 */
function rust(status: string) {
  const staged: Buffer[] = [];
  let size = 0;
  invoke.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
    if (cmd === 'plugin:gallery|append_video_chunk') {
      expect(args.offset).toBe(size);
      const chunk = Buffer.from(args.data as string, 'base64');
      staged.push(chunk);
      size += chunk.length;
      return size;
    }
    if (cmd === 'plugin:gallery|save_video') return { status };
    return undefined;
  });
  return { bytes: () => Buffer.concat(staged) };
}

describe('saveVideoToGallery', () => {
  it('stages the video in order and the chunks reassemble to the same bytes', async () => {
    const bytes = Uint8Array.from({ length: GALLERY_CHUNK_BYTES * 2 + 5 }, (_, i) => i % 251);
    const staged = rust('saved');
    expect(await saveVideoToGallery(new Blob([bytes]), 'r.mp4')).toBe('saved');
    expect(staged.bytes().equals(Buffer.from(bytes))).toBe(true);
    const chunks = invoke.mock.calls.filter(([c]) => c === 'plugin:gallery|append_video_chunk');
    expect(chunks).toHaveLength(3);
    const save = invoke.mock.calls.find(([c]) => c === 'plugin:gallery|save_video')!;
    expect(save[1]).toEqual({
      session: chunks[0][1].session,
      name: 'r.mp4',
      mime: 'video/mp4',
    });
  });

  it('hands the platform the container the video is in', async () => {
    rust('saved');
    await saveVideoToGallery(new Blob([new Uint8Array([1])]), 'v.mov', 'video/quicktime');
    const save = invoke.mock.calls.find(([c]) => c === 'plugin:gallery|save_video')!;
    expect(save[1]).toMatchObject({ name: 'v.mov', mime: 'video/quicktime' });
  });

  it('a refusal is an outcome, not a failure', async () => {
    rust('denied');
    expect(await saveVideoToGallery(new Blob([new Uint8Array([1])]), 'r.mp4')).toBe('denied');
  });

  it('a failed chunk discards the staged copy and throws a typed error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:gallery|append_video_chunk') throw new Error('disk full');
      return undefined;
    });
    await expect(
      saveVideoToGallery(new Blob([new Uint8Array([1])]), 'r.mp4')
    ).rejects.toBeInstanceOf(GalleryError);
    expect(invoke.mock.calls.map(([c]) => c)).toContain('plugin:gallery|discard_video');
  });
});

describe('openDownload: a typed refusal is an answer, not a failure', () => {
  it('resolves when the native side opened the row', async () => {
    invoke.mockResolvedValue({ status: 'opened' });
    await expect(
      openDownload('content://media/external_primary/downloads/1')
    ).resolves.toBeUndefined();
  });

  it('throws a `refused` GalleryError when the row is not one this app saved', async () => {
    invoke.mockResolvedValue({ status: 'refused' });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      openDownload('content://media/external_primary/downloads/1')
    ).rejects.toMatchObject({
      fault: 'refused',
    });
  });

  it('throws `failed` for an IPC error and for an unknown status', async () => {
    invoke.mockRejectedValue(new Error('no handler'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(openDownload('x')).rejects.toMatchObject({ fault: 'failed' });
    invoke.mockResolvedValue({ status: 'weird' });
    await expect(openDownload('x')).rejects.toMatchObject({ fault: 'failed' });
  });
});

describe('the Android save picker and the outcome a restart hid', () => {
  it('passes the session, name and type, and returns the cancel and the saved answers', async () => {
    invoke.mockResolvedValueOnce({ status: 'cancelled' });
    await expect(saveStagedDocumentAs('s1', 'a.pdf', 'application/pdf')).resolves.toEqual({
      status: 'cancelled',
    });
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|save_staged_document_as', {
      session: 's1',
      name: 'a.pdf',
      mime: 'application/pdf',
    });
    invoke.mockResolvedValueOnce({ status: 'saved', name: 'a (1).pdf', written: 5, recorded: 5 });
    await expect(saveStagedDocumentAs('s1', 'a.pdf', 'application/pdf')).resolves.toMatchObject({
      status: 'saved',
      name: 'a (1).pdf',
      written: 5,
    });
  });

  it('rejects a command that did not run and an unknown answer, never a silent success', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error('no activity'));
    await expect(saveStagedDocumentAs('s', 'a', 'b/c')).rejects.toBeInstanceOf(GalleryError);
    invoke.mockResolvedValueOnce({ status: 'saved' }); // no name, no size: not a save we can vouch for
    await expect(saveStagedDocumentAs('s', 'a', 'b/c')).rejects.toBeInstanceOf(GalleryError);
  });

  it('reads the recorded outcome through its own command', async () => {
    invoke.mockResolvedValue({ status: 'abandoned', name: 'x.txt' });
    await expect(takeSaveOutcome()).resolves.toEqual({ status: 'abandoned', name: 'x.txt' });
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|take_save_outcome', undefined);
  });

  it('acknowledges one save by its id, so only that save outcome is taken', async () => {
    invoke.mockResolvedValue({ status: 'none' });
    await takeSaveOutcome('s9');
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|take_save_outcome', { id: 's9' });
  });

  it.each(['failed', 'overwrite_lost', 'busy'])(
    'returns the typed %s refusal of the native side, never a silent success and never a throw',
    async (status) => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      invoke.mockResolvedValueOnce({ status });
      await expect(saveStagedDocumentAs('s', 'a', 'b/c')).resolves.toEqual({ status });
    }
  );
});
