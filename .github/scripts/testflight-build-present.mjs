/**
 * IS THIS BUILD NUMBER ALREADY IN APP STORE CONNECT? Asked BEFORE `altool` uploads, so a re-run of
 * an iOS job whose LATE step failed (the release-asset upload, a runner fault) does not hand Apple
 * a binary it will refuse.
 *
 * WHY A QUESTION AND NOT A PARSED REFUSAL. `altool` answers a repeated upload with prose
 * (`-19232`, `ITMS-4238`), and `ios.yml` still reads that as the last line of defence. But the
 * build number is a fact Apple can be ASKED for, by status and by field, and a decision that does
 * not depend on altool's wording survives the day the wording changes.
 *
 * THE CLASSIFICATION IS BY STATUS AND FIELD, NEVER BY MESSAGE (`decideUpload`):
 *   - 200 with a `data` list carrying a build whose `attributes.version` is this number -> skip
 *   - 200 with an EMPTY `data` list                                                  -> upload
 *   - anything else (no answer, 401/403, 5xx, a body without a `data` list)           -> FAIL
 *
 * THE LAST ARM IS THE POINT. "I could not ask" is not "the build is absent" and it is not "the
 * build is present": skipping on it would ship a release with no iOS build behind a green job, and
 * uploading on it would be the blind retry this script exists to avoid. The job goes red, and a
 * re-run asks again.
 *
 * KNOWN GAP, deliberately not papered over: a build uploaded seconds ago may not LIST yet (Apple
 * processes for minutes). The question then answers "upload", altool answers "redundant", and
 * `ios.yml`'s narrow `ITMS-4238` arm keeps that case green.
 *
 * Usage (CI): ASC_KEY_ID ASC_ISSUER_ID ASC_API_KEY_P8 (base64) APP_BUNDLE_ID BUILD_NUMBER
 *   bun .github/scripts/testflight-build-present.mjs
 * writes `present=true|false` to $GITHUB_OUTPUT; exits 1 when the answer cannot be had.
 */

import { appendFileSync } from 'node:fs';
import { ApiError, client, mintToken } from '../../tools/app-store/submit.mjs';

/**
 * The upload decision from the answer of `GET /v1/builds?filter[app]=..&filter[version]=..`.
 *
 * @param {{buildNumber: string, answer: any}} input `answer` is the parsed JSON body of a 2xx reply
 * @returns {{action: 'skip' | 'upload', why: string} | {action: 'fail', why: string}}
 */
export function decideUpload({ buildNumber, answer }) {
  if (!Array.isArray(answer?.data))
    return { action: 'fail', why: 'App Store Connect answered without a `data` list' };
  const held = answer.data.find((b) => b?.attributes?.version === String(buildNumber));
  if (held) return { action: 'skip', why: `build ${buildNumber} is already in App Store Connect` };
  // A row for ANOTHER number means the filter was not honoured: not evidence of absence.
  if (answer.data.length > 0)
    return { action: 'fail', why: 'the builds filter returned rows that are not this build' };
  return { action: 'upload', why: `build ${buildNumber} is not in App Store Connect yet` };
}

/**
 * Ask Apple, through an injected `api` (so the self-test needs no network). A transport failure or
 * any non-2xx status is an ApiError and becomes `fail`, never `upload`.
 *
 * @param {{api: (m: string, p: string) => Promise<any>, bundleId: string, buildNumber: string}} input
 */
export async function checkBuild({ api, bundleId, buildNumber }) {
  try {
    const apps = await api(
      'GET',
      `/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1`
    );
    const app = apps?.data?.[0];
    if (!app)
      return { action: 'fail', why: `no app with bundle id ${bundleId} is visible to this key` };
    const answer = await api(
      'GET',
      `/v1/builds?filter[app]=${app.id}&filter[version]=${encodeURIComponent(buildNumber)}&limit=1`
    );
    return decideUpload({ buildNumber, answer });
  } catch (e) {
    // ANY error fails, an ApiError or not (a parse error, a bug): "unknown" is never skip or upload.
    const kind = e instanceof ApiError ? 'could not ask App Store Connect' : 'unexpected error';
    return { action: 'fail', why: `${kind}: ${e instanceof Error ? e.message : String(e)}` };
  }
}

async function main() {
  const need = (k) => {
    const v = process.env[k];
    if (!v) {
      process.stderr.write(`::error::${k} is required\n`);
      process.exit(1);
    }
    return v;
  };
  const keyId = need('ASC_KEY_ID');
  const issuerId = need('ASC_ISSUER_ID');
  const privateKey = Buffer.from(need('ASC_API_KEY_P8'), 'base64').toString('utf8');
  const buildNumber = need('BUILD_NUMBER');
  const verdict = await checkBuild({
    api: client(() => mintToken({ keyId, issuerId, privateKey })),
    bundleId: need('APP_BUNDLE_ID'),
    buildNumber,
  });
  if (verdict.action === 'fail') {
    process.stderr.write(`::error::${verdict.why}\n`);
    process.exit(1);
  }
  process.stdout.write(`${verdict.why}\n`);
  if (process.env.GITHUB_OUTPUT)
    appendFileSync(process.env.GITHUB_OUTPUT, `present=${verdict.action === 'skip'}\n`);
}

if (import.meta.main) await main();
