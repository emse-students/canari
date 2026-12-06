/**
 * Self-test of `.github/scripts/testflight-build-present.mjs`: the upload decision against recorded
 * App Store Connect answers, and the wiring in `ios.yml`. No network.
 * Run: bun .github/scripts/tests/testflight-build-present.test.mjs
 */
import { readFileSync } from 'node:fs';
import { ApiError } from '../../../tools/app-store/submit.mjs';
import { checkBuild, decideUpload } from '../testflight-build-present.mjs';

let failed = 0;
const eq = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
  if (!ok) {
    failed++;
    console.log(`  got  ${JSON.stringify(got)}\n  want ${JSON.stringify(want)}`);
  }
};

const N = '100800202';
const present = { data: [{ type: 'builds', id: 'b1', attributes: { version: N } }] };

eq(
  'a listed build skips the upload',
  decideUpload({ buildNumber: N, answer: present }).action,
  'skip'
);
eq('an empty list uploads', decideUpload({ buildNumber: N, answer: { data: [] } }).action, 'upload');
eq('a body without a data list fails', decideUpload({ buildNumber: N, answer: {} }).action, 'fail');
eq('null fails', decideUpload({ buildNumber: N, answer: null }).action, 'fail');
eq(
  'a row for another number fails (filter not honoured)',
  decideUpload({ buildNumber: N, answer: { data: [{ attributes: { version: '1' } }] } }).action,
  'fail'
);

/** A fake API answering the two routes, or throwing what the real client throws. */
const fake =
  ({ builds, appsError, buildsError }) =>
  async (method, path) => {
    if (path.startsWith('/v1/apps')) {
      if (appsError) throw appsError;
      return { data: [{ id: 'app1' }] };
    }
    if (path.startsWith(`/v1/builds?filter[app]=app1&filter[version]=${N}`)) {
      if (buildsError) throw buildsError;
      return builds;
    }
    throw new Error(`unexpected route ${method} ${path}`);
  };
const run = (f) => checkBuild({ api: fake(f), bundleId: 'fr.emse.canari', buildNumber: N });
const apiErr = (status) =>
  new ApiError({ method: 'GET', path: '/x', status, detail: 'whatever words', attempts: 4 });

eq('build on TestFlight -> skip', (await run({ builds: present })).action, 'skip');
eq('build absent -> upload', (await run({ builds: { data: [] } })).action, 'upload');
eq('unreachable API (status 0) -> fail', (await run({ buildsError: apiErr(0) })).action, 'fail');
eq('503 -> fail, never upload', (await run({ buildsError: apiErr(503) })).action, 'fail');
eq('401 -> fail', (await run({ buildsError: apiErr(401) })).action, 'fail');
eq('a non-ApiError (parse error) -> fail', (await run({ buildsError: new SyntaxError('x') })).action, 'fail');
eq('401 on the app lookup -> fail', (await run({ appsError: apiErr(401) })).action, 'fail');

// Wiring: the question precedes altool, and the upload is gated on its answer.
const wf = readFileSync(new URL('../../workflows/ios.yml', import.meta.url), 'utf8');
const ask = wf.indexOf('bun .github/scripts/testflight-build-present.mjs');
const up = wf.indexOf('xcrun altool --upload-app');
eq('ios.yml asks before altool uploads', ask > 0 && up > ask, true);
eq(
  'ios.yml skips altool when the build is present',
  wf.includes('BUILD_PRESENT: ${{ steps.asc_build.outputs.present }}'),
  true
);

if (failed) {
  console.log(`${failed} failed`);
  process.exit(1);
}
console.log('all passed');
