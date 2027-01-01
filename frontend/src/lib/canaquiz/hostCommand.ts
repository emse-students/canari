import { Log } from '$lib/utils/Log';
import { HostViewStaleError } from './gameApi';

/** What the host page gives a command: the call, the read that follows it, and the notice to show. */
export interface HostCommandIo {
  run: () => Promise<void>;
  /** Re-reads the game; runs once after every command, whatever its outcome. */
  refresh: (why: string) => Promise<void>;
  /** The failure line to show, or null to clear it. */
  setFailure: (text: string | null) => void;
  failureText: string;
}

/**
 * Runs one host command and says whether the server accepted it. A refusal shows `failureText`; a
 * {@link HostViewStaleError} (the game moved on before the tap) shows NOTHING: the refresh is the
 * answer. Either way the game is re-read exactly once.
 */
export async function runHostCommand(io: HostCommandIo): Promise<boolean> {
  io.setFailure(null);
  try {
    await io.run();
    await io.refresh('host command');
    return true;
  } catch (err) {
    if (err instanceof HostViewStaleError) {
      Log.i('CANAQUIZ', 'host command was stale, showing the current state', err);
      await io.refresh('host command stale');
      return false;
    }
    Log.w('CANAQUIZ', 'host command refused', err);
    io.setFailure(io.failureText);
    await io.refresh('host command failed');
    return false;
  }
}
