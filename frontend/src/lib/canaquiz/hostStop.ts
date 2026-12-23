import { Log } from '$lib/utils/Log';

/**
 * The host's "stop": runs the end command and leaves the game screen ONLY when the server accepted
 * it. A refused end leaves the game running, so the host stays on its screen (the failure notice is
 * the command's own) instead of orphaning a live game. Returns whether it left.
 */
export async function endThenLeave(
  end: () => Promise<boolean>,
  leave: () => Promise<void>
): Promise<boolean> {
  if (!(await end())) {
    Log.w('CANAQUIZ', 'the game could not be ended, the host stays on its screen');
    return false;
  }
  await leave();
  return true;
}
