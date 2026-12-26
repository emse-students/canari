/**
 * `openConversation`'S AIM LOOP MUST NEVER HIDE A PRODUCT DEFECT OR PASS ON THE WRONG CONVERSATION.
 *
 *   bun archive/open-aim-selftest.mjs
 *
 * HEAL-REVOKE-5 (2026-12-25) review: a retry that could pass after a click that LANDED and opened
 * nothing would mask the defect under investigation, and two misses fell through to a bare
 * "some composer is open" check that passes on desktop with ANOTHER conversation open.
 */
import { aimUntilOpen, headerNamesTitle } from '../open-aim.mjs';

let failures = 0;
const ok = (label, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}   ${label}`);
  if (!cond) failures++;
};

const MISS = () => Promise.reject(new Error('click missed its target: [x] - taken by {...}'));
const landed =
  (extra = {}) =>
  () =>
    Promise.resolve({ received: { expected: true, rerendered: false, ...extra } });

/** Runs the loop with a scripted page; returns `{ ok, error, clicks, logs, result }`. */
async function run({ clicks, openAfter = [], state = 'composer', header = 'Group A' }) {
  let n = 0;
  const logs = [];
  const out = { clicks: 0 };
  try {
    out.result = await aimUntilOpen({
      click: () => {
        out.clicks += 1;
        return clicks[n++]();
      },
      opened: () => Promise.resolve(openAfter[n - 1] === true),
      readState: () => Promise.resolve(state),
      readHeader: () => Promise.resolve(header),
      title: 'Group A',
      name: 'Group A',
      port: 9225,
      log: (l) => logs.push(l),
    });
    out.ok = true;
  } catch (e) {
    out.ok = false;
    out.error = String(e.message);
  }
  out.logs = logs;
  return out;
}

let r = await run({ clicks: [landed()], openAfter: [true] });
ok(
  'one landed aim that opens it passes with one observation',
  r.ok && r.clicks === 1 && r.result.aims.length === 1
);

r = await run({ clicks: [MISS, landed()], openAfter: [false, true] });
ok(
  'a miss then a landed aim that opens passes, and keeps the first observation',
  r.ok && r.result.aims[0].includes('missed') && r.result.aims.length === 2
);

r = await run({ clicks: [landed({ rerendered: true }), landed()], openAfter: [false, true] });
ok(
  'a re-rendered row then an aim that opens passes, saying so',
  r.ok && r.result.aims[0].includes('re-rendered')
);

r = await run({
  clicks: [landed(), landed()],
  openAfter: [false, true],
  state: 'nothing',
  header: '',
});
ok(
  'LANDED and nothing re-rendered and nothing opened FAILS without a second aim',
  !r.ok &&
    r.clicks === 1 &&
    r.error.includes('aim 1: landed on the tile=true') &&
    r.error.includes('no composer')
);

const unseenMouse = () => Promise.resolve({ modality: 'mouse', received: null });
const unseenTouch = () => Promise.resolve({ modality: 'touch', received: null });

r = await run({ clicks: [unseenMouse, landed()], openAfter: [false, true] });
ok(
  'a mouse click nobody observed is aimed again, and the second aim that opens passes',
  r.ok && r.clicks === 2 && r.result.aims[0].includes('never observed')
);

r = await run({ clicks: [unseenMouse, unseenMouse], state: 'nothing', header: '' });
ok(
  'two unobserved mouse clicks FAIL naming both aims',
  !r.ok && r.clicks === 2 && r.error.includes('aim 1') && r.error.includes('aim 2')
);

r = await run({ clicks: [unseenTouch, landed()], openAfter: [false, true], state: 'nothing', header: '' });
ok(
  'an unobserved TOUCH click is not retried (its click is synthesised later)',
  !r.ok && r.clicks === 1
);

r = await run({ clicks: [unseenMouse], openAfter: [true] });
ok('an unobserved mouse click that nevertheless opened it passes at once', r.ok && r.clicks === 1);

r = await run({ clicks: [MISS, MISS] });
ok(
  'two misses FAIL even when some other conversation has a composer',
  !r.ok &&
    r.clicks === 2 &&
    r.error.includes('missed its tile') &&
    r.error.includes('aim 1') &&
    r.error.includes('aim 2')
);

r = await run({ clicks: [landed()], openAfter: [true], header: 'Somebody Else' });
ok(
  'a composer for ANOTHER conversation is a failure, naming the header',
  !r.ok && r.error.includes('NOT "Group A"') && r.error.includes('Somebody Else')
);

r = await run({
  clicks: [landed({ rerendered: true }), landed({ rerendered: true })],
  openAfter: [false, false],
  state: 'nothing',
  header: '',
});
ok(
  'two re-renders and nothing opened FAIL with both observations',
  !r.ok && r.error.includes('aim 1') && r.error.includes('aim 2')
);

{
  let k = 0;
  let error = '';
  try {
    await aimUntilOpen({
      click: () =>
        k++ === 0 ? MISS() : Promise.reject(new Error('no stable element for selector: [x]')),
      opened: () => Promise.resolve(false),
      readState: () => Promise.resolve('nothing'),
      readHeader: () => Promise.resolve(''),
      title: 'Group A',
      name: 'Group A',
      port: 1,
      log: () => {},
    });
  } catch (e) {
    error = String(e.message);
  }
  ok(
    'an aim-2 "no stable element" carries the aim-1 observation',
    error.includes('no stable element') && error.includes('aim 1')
  );
}

ok(
  'header match: same name, case and spacing ignored',
  headerNamesTitle('  GROUP   a  ', 'Group A')
);
ok('header match: another name does not match', !headerNamesTitle('Beta', 'Group A'));
ok(
  'header match: an EMPTY header is not yet open, so it never matches',
  !headerNamesTitle('', 'Group A')
);
ok(
  'header match: an empty title never matches',
  !headerNamesTitle('Group A', '') && !headerNamesTitle('', '')
);

r = await run({ clicks: [landed()], openAfter: [true], header: '' });
ok(
  'a composer whose header stays empty FAILS with header=""',
  !r.ok && r.error.includes('header=""')
);

r = await run({ clicks: [landed({ rerendered: true }), MISS] });
ok(
  'a re-render then a miss is worded from the outcomes, not "every aim missed"',
  !r.ok &&
    r.error.includes('the last aim') &&
    r.error.includes('re-rendered') &&
    !r.error.includes('every aim')
);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('open-aim-selftest: all checks passed');
