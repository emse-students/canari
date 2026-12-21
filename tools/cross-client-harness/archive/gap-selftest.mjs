/**
 * THE GAP ROWS' PULL REWRITES AND JUDGEMENTS, PINNED (`gaprows.mjs`).
 *
 * A rewrite that drops the wrong row, or drops a whole page, makes a GAP row measure the rig instead
 * of the client - an empty page ends the client's drain (`pullPendingMessagesJson`), which would turn
 * GAP-1 into a member that simply received nothing. So each transform is driven on pages shaped as
 * `GET /api/mls/messages/:user/:device` answers them, and each judge on a clean outcome broken one
 * assertion at a time. Pure: no rig, no browser, no `names.mjs`.
 *
 *   bun archive/gap-selftest.mjs
 */
import {
  COMMIT_LOG,
  GAP4_SKIP,
  GAP_ROWS,
  PENDING_PULL,
  captureRows,
  dropCommitRows,
  gapOneOwn,
  injectRows,
  linesAbout,
  ownEchoLine,
  pastFrameOwn,
  observeFirstRow,
  pullCursorToken,
  pullMoved,
  readdressRow,
  startAtCursor,
  tooDistantOwn,
} from '../gaprows.mjs';

let failures = 0;
const ok = (label, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}   ${label}`);
  if (!cond) failures++;
};
const allOk = (as) => as.length > 0 && as.every((a) => a.ok);

const G = '11111111-2222-3333-4444-555555555555';
const OTHER = '99999999-2222-3333-4444-555555555555';
const row = (id, over = {}) => ({ id, groupId: G, isCommit: false, isWelcome: false, senderId: 'u1', createdAt: `2026-10-25T10:00:0${id.length % 10}.000Z`, ...over });

// ── the table ────────────────────────────────────────────────────────────────────────────────────
console.log('the table');
ok('the pull is matched by METHOD too (the ACK shares the prefix)', PENDING_PULL.method === 'GET' && COMMIT_LOG.method === 'GET');
ok('GAP-1 makes two commits, so its frames are N+2', GAP_ROWS['GAP-1'].adds.length === 2 && GAP_ROWS['GAP-1'].adds.every((d) => GAP_ROWS['GAP-1'].devices.includes(d)));
ok('GAP-2 goes past max_past_epochs (2)', GAP_ROWS['GAP-2'].pastEpochs > 2);
ok('GAP-3 skips past the forward distance (2000) and sends more than it skips', GAP_ROWS['GAP-3'].skip > 2000 && GAP_ROWS['GAP-3'].send > GAP_ROWS['GAP-3'].skip);
ok('GAP-4 is absent and its SKIPPED reason names the writer', !GAP_ROWS['GAP-4'] && /shared-payload writer/.test(GAP4_SKIP));

// ── GAP-1: the commits out of the pull ──────────────────────────────────────────────────────────
console.log('dropCommitRows');
{
  const page = [row('c1', { isCommit: true }), row('a1'), row('c2', { isCommit: true }), row('x1', { groupId: OTHER, isCommit: true }), row('a2')];
  const rec = {};
  const out = JSON.parse(dropCommitRows(G)(JSON.stringify(page), rec));
  ok("this group's commits are taken out", !out.some((r) => r.id === 'c1' || r.id === 'c2') && rec.dropped.join() === 'c1,c2');
  ok('its frames, and ANOTHER group\'s commit, stay', out.map((r) => r.id).join() === 'a1,x1,a2');
  ok('the group id is compared case-insensitively', JSON.parse(dropCommitRows(G.toUpperCase())(JSON.stringify(page), {})).length === 3);
  const onlyCommits = JSON.stringify([row('c1', { isCommit: true })]);
  const rec2 = {};
  ok('a page of nothing but its commits is passed whole - never an empty page', dropCommitRows(G)(onlyCommits, rec2) === onlyCommits && rec2.keptAllCommits === 1 && !rec2.dropped);
  ok('a page with nothing to drop is returned byte for byte', dropCommitRows(G)(JSON.stringify([row('a1')]), {}) === JSON.stringify([row('a1')]));
  ok('a body that is not a JSON array is passed through', dropCommitRows(G)('<html>', {}) === '<html>');
}

// ── GAP-2: capture, re-address, replay at the front ─────────────────────────────────────────────
console.log('captureRows / injectRows / readdressRow');
{
  const got = [];
  const text = JSON.stringify([row('a1'), row('b1', { senderId: 'u2' })]);
  ok('a capture changes nothing', captureRows((r) => r.senderId === 'u2', got)(text, {}) === text);
  ok('... and copies what its predicate selects', got.length === 1 && got[0].id === 'b1');
  const back = readdressRow(got[0], { recipientId: 'u2', deviceId: 'd2' });
  ok('a re-addressed row keeps its frame and changes only its address', back.id === 'b1' && back.recipientId === 'u2' && back.deviceId === 'd2' && back.senderId === 'u2');
  const rec = {};
  const out = JSON.parse(injectRows([row('old')])(JSON.stringify([row('n1'), row('n2')]), rec));
  ok('the replayed row goes IN FRONT, so the next page is asked after a genuine row', out.map((r) => r.id).join() === 'old,n1,n2');
  ok('... and the record names it', rec.injected.join() === 'old');
  ok('an empty page still carries the replay', JSON.parse(injectRows([row('old')])('[]', {})).length === 1);
}

// ── GAP-3: the first page starts after the cut ──────────────────────────────────────────────────
console.log('startAtCursor / pullCursorToken / pullMoved');
{
  // THE SAME VECTOR as apps/chat-delivery-service/src/utils/pull-cursor.spec.ts ("pins the token's wire form").
  const T = '2026-12-17T10:00:00.123456';
  const ID = '0f0f0f0f-0000-4000-8000-00000000a1b2';
  const VECTOR = 'k1.MjAyNi0xMi0xN1QxMDowMDowMC4xMjM0NTZ8MGYwZjBmMGYtMDAwMC00MDAwLTgwMDAtMDAwMDAwMDBhMWIy';
  const token = pullCursorToken(T, ID);
  ok("the token is the server's wire form", token === VECTOR);
  ok('an instant at millisecond resolution is refused, as the server would', (() => { try { pullCursorToken('2026-12-17T10:00:00.123', ID); return false; } catch { return true; } })());
  ok('a malformed id is refused', (() => { try { pullCursorToken(T, 'not-a-uuid'); return false; } catch { return true; } })());

  const first = 'https://h/api/mls/messages/u/d?limit=500&cursor=start&caps=x';
  const moved = new URL(startAtCursor(token)(first));
  ok('the first page (cursor=start) is asked after the cut row', moved.searchParams.get('cursor') === token && moved.searchParams.get('limit') === '500' && moved.searchParams.get('caps') === 'x');
  ok('no date parameter is added (the server ignores one)', !moved.searchParams.has('after'));
  const later = 'https://h/api/mls/messages/u/d?limit=500&cursor=k1.abc';
  ok("a later page keeps the client's own paging", startAtCursor(token)(later) === later);

  const rec = {};
  ok('the observer returns the page untouched', observeFirstRow('[{"id":"r5"},{"id":"r6"}]', rec) === '[{"id":"r5"},{"id":"r6"}]');
  ok('... and records the first row answered', rec.firstId === 'r5');
  const empty = {};
  observeFirstRow('[]', empty);
  ok('an empty page records no first row', empty.firstId === null);

  const asked = { mode: 'rewrite-url', changed: true, gaveUrl: moved.toString() };
  ok('the pull MOVED: a token was asked and the answer began past the oldest row', pullMoved([asked, { mode: 'rewrite', firstId: 'r2051' }], 'r1') === true);
  ok('NOT moved when the server still answered from the oldest row', pullMoved([asked, { mode: 'rewrite', firstId: 'r1' }], 'r1') === false);
  ok('NOT moved when the URL was not rewritten', pullMoved([{ ...asked, changed: false }, { mode: 'rewrite', firstId: 'r2051' }], 'r1') === false);
  ok('NOT moved when only `start` was asked (a changed url that carries no token)', pullMoved([{ ...asked, gaveUrl: first }, { mode: 'rewrite', firstId: 'r2051' }], 'r1') === false);
  ok('NOT moved when the answer was empty', pullMoved([asked, { mode: 'rewrite', firstId: null }], 'r1') === false);
  ok('NOT moved when the answer was never observed', pullMoved([asked], 'r1') === false);
}

// ── the lines a GAP row reads ───────────────────────────────────────────────────────────────────
console.log('linesAbout');
const S = G.slice(0, 8);
const L = linesAbout(
  [
    `[GAP] ${S}… frozen behind >30s and rung-1 replay failed - forget + welcome_request`,
    { text: `[MLS] LOST frame for ${S}… from u1: generation too far ahead of our sender ratchet - x`, level: 'log' },
    `[MLS] Duplicate delivery for ${S}… - silent ACK (past epoch application frame, already read by live delivery, frame ab)`,
    `[MLS] Decryption error for ${S}… (unknown): x → re-add`,
    `[GAP] ${OTHER.slice(0, 8)}… live frame ahead`,
  ],
  G
);
ok('each kind is counted for THIS group only', L.gap.length === 1 && L.rung2.length === 1 && L.lost.length === 1 && L.generationGap.length === 1 && L.duplicate.length === 1 && L.reAdd.length === 1);

// ── the judges ──────────────────────────────────────────────────────────────────────────────────
console.log('GAP-1 judge');
const none = linesAbout([], G);
const gapOnly = linesAbout([`[GAP] ${S}… replaying`], G);
const g1 = (over = {}) => gapOneOwn({ dropped: ['c1', 'c2'], held: 1, shown: { m1: 1, m2: 1 }, lines: gapOnly, ...over });
ok('commits dropped, rung 1 held, every frame once -> all hold', allOk(g1()));
ok('a frame shown twice fails', !allOk(g1({ shown: { m1: 2, m2: 1 } })));
ok('a frame never shown (dropped by the client) fails', !allOk(g1({ shown: { m1: 0, m2: 1 } })));
ok('no gap met (the pull carried the commits) fails', !allOk(g1({ lines: none })));
ok('rung 1 never asked fails', !allOk(g1({ held: 0 })));
ok('a forget + re-Welcome where rung 1 should heal fails', !allOk(g1({ lines: linesAbout([`[GAP] ${S}… forget + welcome_request`], G) })));

console.log('GAP-2 judge');
// #2421's own-echo line, verbatim (head c2485931a, a console.warn), which GAP-2 must see once beside the duplicate.
const ECHO = `[MLS] Own frame for ${S}… delivered back to this device (pull, queue 747b77ae-b04d-4490-846d-e1e33e44be41) - ACKed, not offered to MLS; the fan-out excludes the sending device, so either a rig injected it or the sender exclusion missed (senderId case vs the membership userId)`;
const dup = linesAbout([`[MLS] Duplicate delivery for ${S}… - silent ACK (x)`, ECHO], G);
const g2 = (over = {}) => pastFrameOwn({ injected: 2, epochBefore: 7, epochAfter: 7, shown: { a: 1, b: 1 }, lines: dup, ...over });
ok('classified a duplicate, nothing else, epoch still -> all hold', allOk(g2()));
ok('read as an epoch gap fails', !allOk(g2({ lines: linesAbout([`[MLS] Duplicate delivery for ${S}… x`, `[GAP] ${S}… x`], G) })));
ok('a re-add fails', !allOk(g2({ lines: linesAbout([`[MLS] Duplicate delivery for ${S}… x`, `[MLS] Decryption error for ${S}… (wrong-epoch): x → re-add`], G) })));
ok('the replay shown again fails', !allOk(g2({ shown: { a: 2, b: 1 } })));
// THE QUEUE ANSWERS FIRST for a row already taken in, and its line names no group (2026-10-25).
const QREP = (id) => `[QUEUE] delivery ${id.slice(0, 8)}... arrived twice - the pull listed a row this device had already acknowledged; not decrypting it again, acknowledging it once more`;
const qdup = linesAbout([QREP('cca6907d-d72c-49f7-a658-e38236608c2a'), ECHO], G, ['cca6907d-d72c-49f7-a658-e38236608c2a']);
ok('a queue-level repeat of an INJECTED id is the classification', qdup.duplicate.length === 1 && allOk(g2({ lines: qdup })));
ok('control: a queue repeat of an id that was NOT injected is not', linesAbout([QREP('deadbeef-0000-0000-0000-000000000000')], G, ['cca6907d-d72c-49f7-a658-e38236608c2a']).duplicate.length === 0);
ok('control: with no injected ids a queue repeat counts for nothing', linesAbout([QREP('cca6907d-d72c-49f7-a658-e38236608c2a')], G).duplicate.length === 0);
ok('an epoch that moved fails', !allOk(g2({ epochAfter: 8 })));
// THE OWN FRAME MUST BE RECOGNISED, not merely not lost: an absence passes for a silent drop too.
const noEcho = linesAbout([`[MLS] Duplicate delivery for ${S}… - silent ACK (x)`], G);
ok('control: no own-echo line (a silent drop) FAILS, it does not pass', !allOk(g2({ lines: noEcho })) && g2({ lines: noEcho }).some((a) => !a.ok && a.what.includes('own echo, once (0)')));
ok('the own echo counted twice fails', !allOk(g2({ lines: linesAbout([`[MLS] Duplicate delivery for ${S}… x`, ECHO, ECHO], G) })));
ok('an own echo of ANOTHER group does not count', linesAbout([ECHO.replace(S, 'ffffffff')], G).ownEcho.length === 0);
ok('the narration needle matches the line whatever the delivery detail', ownEchoLine(S).test(ECHO.replace('(pull, queue 747b77ae-b04d-4490-846d-e1e33e44be41)', '(unknown channel, queue none)')));
ok('... at warn level, as watch.mjs renders an unexplained line', ownEchoLine(S).test(`warn: [12:00:00] ${ECHO}`));
ok('... and whatever the cause clause after the ";" says', ownEchoLine(S).test(ECHO.replace(/;.*$/, '; reworded')));
ok('control: a different sentence continuing past "MLS" is not the needle', !ownEchoLine(S).test(`${ECHO.replace(/;.*$/, '')} after all`));
ok('control: a reworded echo is not the needle', !ownEchoLine(S).test(ECHO.replace('ACKed, not offered to MLS', 'ACKed, offered to MLS')));
ok('nothing injected fails', !allOk(g2({ injected: 0 })));

console.log('GAP-3 judge');
const far = linesAbout([`[MLS] LOST frame for ${S}… from u1: generation too far ahead of our sender ratchet - x`], G);
const g3 = (over = {}) => tooDistantOwn({ skipped: 2050, cutAt: '2026-10-25T10:00:00.000Z', lines: far, ...over });
ok('a generation gap, no epoch-gap loop -> all hold', allOk(g3()));
ok('read as an epoch gap fails', !allOk(g3({ lines: linesAbout([`[MLS] LOST frame for ${S}… generation too far ahead`, `[GAP] ${S}… x`], G) })));
ok('no generation gap named fails', !allOk(g3({ lines: none })));
ok('a skip inside the forward distance fails (nothing proved)', !allOk(g3({ skipped: 1500 })));
ok('no cut point fails', !allOk(g3({ cutAt: null })));

if (failures) {
  console.error(`\n${failures} GAP assertion(s) failed`);
  process.exit(1);
}
console.log('all good');
