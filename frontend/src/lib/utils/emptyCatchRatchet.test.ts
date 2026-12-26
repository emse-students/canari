import { describe, expect, it } from 'vitest';
import { relativeTo, sourceFiles } from '../../test/sourceTree';
import { countEmptyCatchBlocks } from '../../test/silentCatches';

/**
 * The ratchet of the empty `catch { }` blocks (backlog entry "frontend hygiene"), the try/catch
 * twin of `silentCatchRatchet.test.ts`. A block with no statement either is an EXPECTED STATE that
 * its comment names (a parser that answers `null`, a service not yet initialised), or a swallowed
 * failure, which must log: `guardedStorage` for a storage call (`utils/browserStorage.ts`), `Log.w`
 * or `swallowed` otherwise. Each file below holds the expected states left after triage; a count
 * may only FALL (lower it here when it does), and a new empty block fails here.
 */
const ALLOWED: Record<string, number> = {
  'lib/associations/api.ts': 1,
  'lib/components/settings/SettingsSecuritySection.svelte': 1,
  'lib/composables/session/sessionConnection.ts': 3,
  'lib/crypto/deviceRecoveryCode.ts': 1,
  'lib/live/api.ts': 1,
  'lib/media.ts': 1,
  'lib/mls-client/bootBenchmark.ts': 1,
  'lib/mls-client/catchupBenchmark.ts': 3,
  'lib/mls-client/messagePipeline/setupMessageHandler.ts': 1,
  'lib/mls-client/mlsRecoveryMetrics.ts': 1,
  'lib/mobile/deepLinkClaims.ts': 1,
  'lib/mobile/nseOutcomes.ts': 1,
  'lib/seo/injectedSeo.ts': 1,
  'lib/services/BaseMlsService.ts': 2,
  'lib/stores/keyboardHeightMemory.ts': 1,
  'lib/utils/apiRefusalError.ts': 1,
  'lib/utils/apiUrl.ts': 1,
  'lib/utils/appLog.ts': 1,
  'lib/utils/appLogSpill.ts': 1,
  'lib/utils/callMediaSession.ts': 1,
  'lib/utils/chat/messageDisplay.ts': 1,
  'lib/utils/chat/pendingChatOpening.ts': 1,
  'lib/utils/chat/selectionAcrossReload.ts': 1,
  'lib/utils/chat/threadSearch.ts': 1,
  'lib/utils/chat/uploadReleaseMarks.ts': 1,
  'lib/utils/composerDrop.ts': 1,
  'lib/utils/composerTransfer.ts': 1,
  'lib/utils/faviconCandidates.ts': 1,
  'lib/utils/inAppBrowserAllowlist.ts': 1,
  'lib/utils/previewTicket.svelte.ts': 1,
  'lib/utils/sealedEntry.ts': 1,
  'test/noRealNetwork.ts': 1,
};

describe('empty catch block ratchet', () => {
  it(
    'every file holds exactly its triaged count of empty catch blocks',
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
        const n = countEmptyCatchBlocks(text, path);
        if (n > 0) seen.add(rel);
        if (n !== (ALLOWED[rel] ?? 0)) over.push(`${rel}: ${n} vs ${ALLOWED[rel] ?? 0}`);
      }
      expect(over).toEqual([]);
      expect(Object.keys(ALLOWED).filter((rel) => !seen.has(rel))).toEqual([]);
    }
  );
});

describe('countEmptyCatchBlocks', () => {
  it('counts a block holding no statement, comment or not, in TypeScript and in a component', () => {
    const ts =
      'try { a(); } catch {}\ntry { b(); } catch (e) { /* why */ }\ntry { c(); } catch (e) { log(e); }';
    expect(countEmptyCatchBlocks(ts, 'x.ts')).toBe(2);
    const svelte =
      '<script lang="ts">\n try { a(); } catch { // why\n }\n try { b(); } catch (e) { log(e); }\n</script>';
    expect(countEmptyCatchBlocks(svelte, 'x.svelte')).toBe(1);
  });
});
