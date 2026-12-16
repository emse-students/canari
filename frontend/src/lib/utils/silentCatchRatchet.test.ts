import { describe, expect, it } from 'vitest';
import { relativeTo, sourceFiles } from '../../test/sourceTree';
import { countSilentCatches } from '../../test/silentCatches';

/**
 * The ratchet of the silent-catch triage (backlog entry "browser storage and frontend hygiene"):
 * a rejection handler that returns nothing (`.catch(() => {})`, `=> undefined`, `=> null`) is
 * either a LEGITIMATE TAIL (another reader has the rejection), a VALUE whose caller branches and
 * logs, or a swallowed failure, which must use `swallowed(tag, what)` (`utils/swallowed.ts`).
 * Each file below holds the shapes left after triage, every one a tail or a value. The count of a
 * file may only FALL (lower it here when it does); a new shape in a file fails here, and the answer is `swallowed(...)` or, for
 * a true tail, a comment naming the other reader and a count raised by one in this table.
 */

const ALLOWED: Record<string, number> = {
  'hooks.client.ts': 1,
  'lib/actions/preloadRouteOnView.ts': 1,
  'lib/admin/lydiaContract.ts': 1,
  'lib/associations/cotisationTag.ts': 1,
  'lib/composables/session/sessionAuth.ts': 2,
  'lib/composables/useMessaging.svelte.ts': 1,
  'lib/db/outboxBlob.ts': 1,
  'lib/db.ts': 1,
  'lib/mail/http1.ts': 1,
  'lib/mail/mailSession.ts': 1,
  'lib/mail/mailShownNotices.ts': 1,
  'lib/mail/mailWatcher.ts': 1,
  'lib/mail/tauriSocketTransport.ts': 1,
  'lib/mail/tlsConnection.ts': 1,
  'lib/mls-client/initializeConnection.ts': 3,
  'lib/mls-client/messagePipeline/setupMessageHandler.ts': 2,
  'lib/mls-client/mlsDeliveryApi.ts': 7,
  'lib/mls-client/mlsStatePersister.ts': 3,
  'lib/mls-client/progressDeadline.ts': 4,
  'lib/mls-client/wasmPrefetch.ts': 1,
  'lib/mobile/quickReplyDrain.ts': 1,
  'lib/profile/alumniMerge.ts': 1,
  'lib/profile/profileEdit.ts': 1,
  'lib/services/authSessions.ts': 1,
  'lib/services/BaseMlsService.ts': 11,
  'lib/services/callGroupCurrent.ts': 3,
  'lib/services/TauriMlsService.ts': 6,
  'lib/utils/callKeyRollover.ts': 1,
  'lib/utils/callNoiseSuppression.ts': 1,
  'lib/utils/chat/actions.ts': 1,
  'lib/utils/chat/epochSendBarrier.ts': 1,
  'lib/utils/chat/fcmCache.ts': 1,
  'lib/utils/chat/hardwareKeyMigration.ts': 1,
  'lib/utils/chat/history.ts': 1,
  'lib/utils/chat/messaging.ts': 1,
  'lib/utils/chat/outbox.ts': 1,
  'lib/utils/chat/uploadReleaseMarks.ts': 1,
  'lib/utils/graine/admissionGate.ts': 1,
  'lib/utils/graine/repair.ts': 1,
  'lib/utils/graine/sessionManager.ts': 1,
  'lib/utils/mediaBodyReader.ts': 1,
  'lib/utils/mediaCacheLedger.ts': 1,
  'lib/utils/segmentedMediaStream.ts': 2,
  'routes/+layout.svelte': 1,
  'routes/calendar/+page.svelte': 1,
  'routes/forms/[id]/edit/+page.svelte': 1,
  'routes/posts/[postId]/+page.ts': 1,
  'test/adoptTransitionAnimations.ts': 1,
};

describe('silent catch ratchet', () => {
  // Parsing the ~1500 sources measured 2-5 s on this machine, over the 5 s default when it is loaded.
  it(
    'every file holds exactly its triaged count of empty rejection handlers',
    { timeout: 60_000 },
    () => {
      const over: string[] = [];
      const seen = new Set<string>();
      const files = sourceFiles({
        under: 'src',
        extensions: ['ts', 'svelte'],
        tests: 'exclude',
        skipDirs: ['wasm', 'paraglide'],
      });
      expect(files.length).toBeGreaterThan(500);
      for (const { path, text } of files) {
        const rel = relativeTo(path, 'src');
        const n = countSilentCatches(text, path);
        if (n > 0) seen.add(rel);
        if (n !== (ALLOWED[rel] ?? 0)) over.push(`${rel}: ${n} vs ${ALLOWED[rel] ?? 0}`);
      }
      expect(over).toEqual([]);
      // A count that fell must be lowered here, so the ratchet never leaves room to climb back.
      const stale = Object.keys(ALLOWED).filter((rel) => !seen.has(rel));
      expect(stale).toEqual([]);
    }
  );
});
