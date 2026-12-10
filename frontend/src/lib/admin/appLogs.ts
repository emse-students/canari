import { apiFetch } from '$lib/utils/apiFetch';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';

/**
 * The logs members sent to the team, as the admin page reads them (`/api/users/admin/app-logs`,
 * core-service `AppLogAdminController`; docs/wiki/app-log-submission.md). The server keeps a log for
 * 30 days and answers platform administrators only.
 */
export interface AppLogSummary {
  id: string;
  userId: string;
  appVersion: string;
  platform: string;
  sizeBytes: number;
  receivedAt: string;
}

const BASE = '/api/users/admin/app-logs';

/** The received logs, newest first, without their text. Throws a typed `ApiRefusalError`. */
export async function listAppLogs(): Promise<AppLogSummary[]> {
  Log.d('AppLogs', 'listing the received logs');
  const res = await apiFetch(`${coreUrl()}${BASE}`);
  if (!res.ok) throw await refusalFromResponse(res, 'app log list failed');
  return (await res.json()) as AppLogSummary[];
}

/** One log's text. Throws a typed `ApiRefusalError` (404 once retention deleted it). */
export async function fetchAppLogText(id: string): Promise<string> {
  Log.d('AppLogs', 'reading one log');
  const res = await apiFetch(`${coreUrl()}${BASE}/${encodeURIComponent(id)}`);
  if (!res.ok) throw await refusalFromResponse(res, 'app log read failed');
  return res.text();
}

/** The file name a downloaded log is saved under: version, platform and day, never the member. */
export function receivedLogFileName(log: AppLogSummary): string {
  const day = log.receivedAt.slice(0, 10).replaceAll('-', '');
  return `canari-log-${log.appVersion}-${log.platform}-${day}-${log.id.slice(0, 8)}.txt`;
}
