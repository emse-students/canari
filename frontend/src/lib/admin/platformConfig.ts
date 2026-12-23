/**
 * THE PLATFORM CONFIG AS THE ADMIN PAGES SEE IT: its type, which sections own which fields, and the
 * diff a save sends. Pure - the load and the save are `platformConfig.svelte.ts`.
 *
 * A section saves ONLY the fields it owns, and of those only the ones that differ from the last
 * answer of the server: a form left open while another admin closed calls (or raised the floor)
 * must never PATCH the other admin's work back as it was loaded.
 */
import type {
  CallAnswerUnlockMode,
  CallRelay,
  CallsMode,
  CheckpointSkipMode,
  GroupCallsMode,
  LivesMode,
  LiveReplaysMode,
  MailMode,
} from '$lib/utils/appVersion';
import type { PushMode } from '$lib/admin/pushMode';
import type { RetentionAdminKey } from '$lib/legal/retention';
import { Log } from '$lib/utils/Log';

type PaymentProviderChoice = 'lydia' | 'disabled';

export type PlatformConfig = {
  maintenanceEnabled: boolean;
  maintenanceMessage: string | null;
  minClientVersion: string;
  paymentProvider: PaymentProviderChoice;
  callsMode: CallsMode;
  livesMode: LivesMode;
  pushMode: PushMode;
  checkpointSkipMode: CheckpointSkipMode;
  callAnswerUnlockMode: CallAnswerUnlockMode;
  liveReplaysMode: LiveReplaysMode;
  mailMode: MailMode;
  groupCallsMode: GroupCallsMode;
  callRelay: CallRelay;
  mediaMaxMb: number;
} & Record<RetentionAdminKey, number>;

export type PlatformFieldKey = keyof PlatformConfig;

/** The fields each settings section owns - the ONLY ones its save may send. */
export const PLATFORM_OWNED_FIELDS = {
  maintenance: ['maintenanceEnabled', 'maintenanceMessage', 'minClientVersion'],
  provider: ['paymentProvider'],
  features: [
    'callsMode',
    'groupCallsMode',
    'callRelay',
    'livesMode',
    'liveReplaysMode',
    'mailMode',
    'checkpointSkipMode',
    'callAnswerUnlockMode',
  ],
  data: [
    'pushMode',
    'mediaMaxMb',
    'retentionReelDays',
    'retentionLiveReplayDays',
    'retentionChatReelDays',
    'retentionIdleFileDays',
  ],
} as const satisfies Record<string, readonly PlatformFieldKey[]>;

/**
 * Sets one draft field from a picker, which speaks in strings: the picker's options ARE the values
 * of the field's union, so the string it hands back is always one of them.
 */
export function setDraftValue(draft: object, key: PlatformFieldKey, value: string): void {
  (draft as Record<string, unknown>)[key] = value;
}

/** One form value as the server would hold it: text trimmed, an empty message stored as `null`. */
function normalized(key: PlatformFieldKey, value: unknown): unknown {
  if (key === 'maintenanceMessage') {
    return typeof value === 'string' ? value.trim() || null : null;
  }
  if (key === 'minClientVersion') return typeof value === 'string' ? value.trim() : value;
  return value;
}

/**
 * The owned fields whose form value differs from the snapshot, and nothing else. A key the section
 * does not own is never read, whatever the draft holds.
 */
export function changedOwnedFields(
  snapshot: PlatformConfig,
  draft: object,
  owned: readonly PlatformFieldKey[]
): Partial<PlatformConfig> {
  const changed: Record<string, unknown> = {};
  for (const key of owned) {
    const value = normalized(key, (draft as Record<string, unknown>)[key]);
    if (value !== snapshot[key]) changed[key] = value;
  }
  Log.d(`admin.platform.changedOwnedFields owned=${owned.length} changed=${Object.keys(changed)}`);
  return changed as Partial<PlatformConfig>;
}

/**
 * Orders two `major.minor.patch[-alpha.N]` versions; a pre-release sorts below its release.
 * `null` when either side is unparsable: the caller must not read that as "equal" or "lower".
 */
export function compareClientVersions(a: string, b: string): number | null {
  const parse = (v: string) => {
    const hit = /^(\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/.exec(v.trim());
    if (!hit) return null;
    return [
      Number(hit[1]),
      Number(hit[2]),
      Number(hit[3]),
      hit[4] === undefined ? Infinity : Number(hit[4]),
    ];
  };
  const left = parse(a);
  const right = parse(b);
  if (!left || !right) return null;
  for (let i = 0; i < 4; i++) {
    if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
  }
  return 0;
}
