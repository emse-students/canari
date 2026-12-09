/**
 * "Envoyer mon journal a l'equipe" (Settings > About): sends the member's in-app log to the server,
 * where only platform administrators read it and where it is deleted after 30 days
 * (docs/wiki/app-log-submission.md).
 *
 * USER-INITIATED AND CONFIRMED: the only caller is the Settings button, behind a confirmation that
 * says what leaves and who reads it. The text is the one the save button produces
 * ({@link buildAppLogExport}) - already redacted line by line before it was stored, with message
 * contents reduced to `[N chars]` - never a second formatter.
 */
import { apiFetch } from './apiFetch';
import { refusalFromResponse } from './apiRefusalError';
import { coreUrl } from './apiUrl';
import { buildAppLogExport } from './appLogExport';
import { Log } from './Log';

/** How a send ended badly, as a type the screen words - never read from an error message. */
export type AppLogSendFailure = 'too_large' | 'rate_limited' | 'refused' | 'transport';

/** Thrown by {@link sendAppLog}; `failure` is decided at the throw from the status, not the prose. */
export class AppLogSendError extends Error {
  constructor(
    readonly failure: AppLogSendFailure,
    message: string
  ) {
    super(message);
    this.name = 'AppLogSendError';
  }
}

/** The status the server answered, as the failure a screen words. Pure. */
export function failureForStatus(status: number): AppLogSendFailure {
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  return 'refused';
}

/** Sends the log; resolves once the server stored it, throws {@link AppLogSendError} otherwise. */
export async function sendAppLog(): Promise<void> {
  const { text, version, platform } = await buildAppLogExport();
  Log.d('AppLogSend', `sending ${text.length} chars`);
  let res: Response;
  try {
    res = await apiFetch(`${coreUrl()}/api/users/me/app-log`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, version, platform }),
    });
  } catch (e) {
    // No answer at all: a transport failure is not a refusal and says nothing about the log.
    Log.w('AppLogSend', 'the send did not reach the server', e);
    throw new AppLogSendError('transport', 'app log send did not reach the server');
  }
  if (!res.ok) {
    const refusal = await refusalFromResponse(res, 'app log send refused');
    Log.w('AppLogSend', `refused: ${refusal.status} ${refusal.code ?? 'no code'}`);
    throw new AppLogSendError(failureForStatus(refusal.status), refusal.message);
  }
  Log.d('AppLogSend', 'stored');
}
