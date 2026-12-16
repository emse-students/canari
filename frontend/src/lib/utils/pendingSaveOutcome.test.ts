// @vitest-environment happy-dom
/**
 * What the member is told when the OS killed the app behind the save picker: the outcome the native
 * side recorded is read once at start (listener first) and said, in the member's language.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { announcePendingSaveOutcome, watchPendingSaveOutcome } from './pendingSaveOutcome';

const takeSaveOutcome = vi.fn();
const showToast = vi.fn();
let android = true;

vi.mock('$lib/reels/gallery', () => ({
  takeSaveOutcome: (...a: unknown[]) => takeSaveOutcome(...a),
}));
vi.mock('$lib/stores/toast.svelte', () => ({ showToast: (...a: unknown[]) => showToast(...a) }));
vi.mock('./appVersion', () => ({ isAndroidTauriRuntime: () => android }));

beforeEach(() => {
  takeSaveOutcome.mockReset();
  showToast.mockReset();
  android = true;
});
afterEach(() => vi.restoreAllMocks());

describe('announcePendingSaveOutcome', () => {
  it('says nothing when nothing is recorded', async () => {
    takeSaveOutcome.mockResolvedValue({ status: 'none' });
    await announcePendingSaveOutcome();
    expect(showToast).not.toHaveBeenCalled();
  });

  it('tells a save that finished after the restart, by its name', async () => {
    takeSaveOutcome.mockResolvedValue({ status: 'saved', name: 'rapport.pdf' });
    await announcePendingSaveOutcome();
    expect(showToast).toHaveBeenCalledWith('Fichier enregistré : rapport.pdf.', 'info');
  });

  it('tells a save that failed halfway into a document that held content, in its own words', async () => {
    takeSaveOutcome.mockResolvedValue({ status: 'overwrite_lost', name: 'a.txt' });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await announcePendingSaveOutcome();
    expect(showToast).toHaveBeenCalledOnce();
    expect(showToast.mock.calls[0][0]).toContain('ancien contenu');
    expect(showToast.mock.calls[0][1]).toBe('error');
  });

  it.each(['failed', 'abandoned'])(
    'tells a save that did not complete (%s) as an error',
    async (status) => {
      takeSaveOutcome.mockResolvedValue({ status });
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      await announcePendingSaveOutcome();
      expect(showToast).toHaveBeenCalledOnce();
      expect(showToast.mock.calls[0][1]).toBe('error');
    }
  );

  it('logs a failed read and says nothing it does not know', async () => {
    takeSaveOutcome.mockRejectedValue(new Error('ipc'));
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    await announcePendingSaveOutcome();
    expect(showToast).not.toHaveBeenCalled();
    expect(err).toHaveBeenCalled();
  });
});

describe('watchPendingSaveOutcome', () => {
  it('listens BEFORE it reads, and tells again on the activity event', async () => {
    const order: string[] = [];
    const add = vi.spyOn(window, 'addEventListener').mockImplementation(() => {
      order.push('listen');
    });
    takeSaveOutcome.mockImplementation(async () => {
      order.push('read');
      return { status: 'none' };
    });
    const dispose = watchPendingSaveOutcome();
    await vi.waitFor(() => expect(order).toEqual(['listen', 'read']));
    add.mockRestore();
    dispose();
  });

  it('wakes on the activity event with a recorded outcome', async () => {
    takeSaveOutcome.mockResolvedValueOnce({ status: 'none' });
    const dispose = watchPendingSaveOutcome();
    await vi.waitFor(() => expect(takeSaveOutcome).toHaveBeenCalledTimes(1));
    takeSaveOutcome.mockResolvedValueOnce({ status: 'saved', name: 'a.txt' });
    window.dispatchEvent(new CustomEvent('canari-save-outcome'));
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledOnce());
    dispose();
  });

  it('does nothing off Android', () => {
    android = false;
    const dispose = watchPendingSaveOutcome();
    expect(takeSaveOutcome).not.toHaveBeenCalled();
    dispose();
  });
});
