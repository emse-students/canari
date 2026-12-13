import { apiFetch } from './apiFetch';
import { coreUrl } from './apiUrl';
import { getClientAppVersion } from './appVersion';
import { clientPlatformLabel } from './clientPlatformLabel';
import { pendingDeletedAccountWipes, type AccountWipeReason } from './deletedAccountMarker';

/**
 * The ids whose refused case collision the server HEARD of, durable so it is told once per marker and
 * not once per start (a start-up resume asks every time). An allowlist of ids, never a clock.
 */
const REPORTED_KEY = 'canari_case_collision_reported:v1';

/** The ids a report is in flight for, so two callers of one start send one request. */
const inFlight = new Set<string>();

/** What the report carries to tell the causes of a collision apart - no account id among it. */
export interface CaseCollisionEvidence {
  reason: AccountWipeReason;
  twins: number;
  twinsAlsoOwed: number;
  ownIdLowerCase: boolean;
  native: boolean;
}

/** The evidence of one refused wipe, from what the wipe already knows. Pure. */
export function caseCollisionEvidence(
  userId: string,
  twins: readonly string[],
  owed: readonly string[],
  reason: AccountWipeReason,
  native: boolean
): CaseCollisionEvidence {
  return {
    reason,
    twins: twins.length,
    twinsAlsoOwed: twins.filter((t) => owed.includes(t)).length,
    ownIdLowerCase: userId === userId.toLowerCase(),
    native,
  };
}

function readReported(): string[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(REPORTED_KEY) ?? '[]');
    if (!Array.isArray(parsed)) throw new Error('not a list');
    return parsed.filter((v): v is string => typeof v === 'string');
  } catch (e) {
    console.error(
      '[DEL-LOCAL] the case-collision report record is unreadable - reading it as empty:',
      e
    );
    return [];
  }
}

/**
 * Tells the server, ONCE PER MARKER, that a wipe was refused for a case collision: the one thing that
 * keeps such a marker from being owed in silence (nothing wipes automatically, a human decides, and a
 * client console is collected nowhere). Delivered means the 2xx was read: only then is the id
 * remembered, so a send that failed (signed out at a start-up resume, offline) is tried again at the
 * next start. Entries of ids no longer owed are dropped, so a new marker for the same id reports again.
 * NEVER THROWS: a failure is a line at ERROR, the wipe's refusal is unchanged.
 */
export async function reportCaseCollisionOnce(
  userId: string,
  evidence: CaseCollisionEvidence
): Promise<boolean> {
  const tag = `[DEL-LOCAL] ${userId.slice(0, 8)}`;
  try {
    const owed = pendingDeletedAccountWipes();
    const stored = readReported();
    const kept = stored.filter((id) => owed.includes(id));
    // A marker that is gone takes its entry with it, so the id's next marker is reported afresh.
    if (kept.length !== stored.length) localStorage.setItem(REPORTED_KEY, JSON.stringify(kept));
    if (kept.includes(userId)) {
      console.log(`${tag} case collision already reported for this marker - not sent again`);
      return true;
    }
    if (inFlight.has(userId)) return false;
    inFlight.add(userId);
    try {
      console.error(
        `${tag} reporting the case collision to the server (${JSON.stringify(evidence)})`
      );
      const res = await apiFetch(`${coreUrl()}/api/users/me/client-anomaly`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          kind: 'wipe-case-collision',
          version: getClientAppVersion(),
          platform: clientPlatformLabel(),
          ...evidence,
        }),
      });
      if (!res.ok) {
        console.error(
          `${tag} the case-collision report was refused (${res.status}) - tried again at the next start`
        );
        return false;
      }
      // Remembered only while the marker stands: a report sent for an id no longer owed would
      // silence the NEXT marker of that id.
      if (pendingDeletedAccountWipes().includes(userId)) {
        localStorage.setItem(REPORTED_KEY, JSON.stringify([...kept, userId]));
      }
      return true;
    } finally {
      inFlight.delete(userId);
    }
  } catch (e) {
    console.error(
      `${tag} the case-collision report was not delivered - tried again at the next start:`,
      e
    );
    return false;
  }
}
