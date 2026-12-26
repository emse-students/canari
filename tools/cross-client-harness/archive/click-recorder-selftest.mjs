/**
 * THE CLICK RECORDER MUST NOT CALL A CLICK ON THE RIGHT ROW A MISS BECAUSE THE ROW WAS RE-RENDERED.
 *
 *   bun archive/click-recorder-selftest.mjs
 *
 * HEAL-REVOKE-5 (2026-12-25) died on "click missed its target: [data-conversation-tile=...] -
 * taken by a SPAN" for the one group that had just arrived on the returned device. The recorder
 * resolved the tile once, when it was armed; a keyed list row replaced between the arming and the
 * dispatch left it holding a detached node, so a click landing on the replacement was reported as a
 * miss. `clickRecorderSource` re-resolves a detached target by its CSS selector and says so
 * (`rerendered`). This drives the real script against a stand-in document.
 */
import { clickRecorderSource } from '../cdp.mjs';

let failures = 0;
const ok = (label, cond) => {
  console.log(`  ${cond ? 'ok  ' : 'FAIL'}   ${label}`);
  if (!cond) failures++;
};

/** A node: `contains` is subtree membership, as the DOM's. */
const node = (tag, text = '', children = []) => {
  const n = {
    tagName: tag,
    innerText: text,
    children,
    getAttribute: () => null,
    closest: () => null,
    contains: (o) => o === n || children.some((c) => c.contains(c === o ? c : o)),
  };
  return n;
};

/**
 * Runs the recorder against `doc`, with `armedOn` as what the selector resolved to at arm time and
 * `clickedOn` as what the pointer landed on; returns what it recorded.
 */
function record({ selector, armedOn, clickedOn, live, matching = live }) {
  let listener = null;
  const window = {};
  const document = {
    contains: (n) => live.includes(n),
    querySelectorAll: () => matching,
    removeEventListener: () => {},
    addEventListener: (_t, fn) => {
      listener = fn;
    },
  };
  // RESOLVE is the page-side resolver; at arm time it answered `armedOn`.
  const src = clickRecorderSource(selector).replace(/\(function \(sel\) \{[\s\S]*?\}\)\(/, '(function () { return window.__armedOn; })(');
  window.__armedOn = armedOn;
  new Function('window', 'document', `return ${src}`)(window, document);
  listener({ target: clickedOn, clientX: 1, clientY: 2 });
  return window.__lastClick;
}

const label = node('SPAN', 'preview');
const oldTile = node('BUTTON', 'row', [label]);
const newLabel = node('SPAN', 'preview');
const newTile = node('BUTTON', 'row', [newLabel]);
const stranger = node('SPAN', 'another row');
const strangerTile = node('BUTTON', 'other', [stranger]);
const SEL = '[data-conversation-tile="g1"]';

let r = record({ selector: SEL, armedOn: oldTile, clickedOn: label, live: [oldTile] });
ok('a click inside the armed tile is expected, not re-rendered', r.expected === true && r.rerendered === false);

r = record({ selector: SEL, armedOn: oldTile, clickedOn: newLabel, live: [newTile] });
ok('a click inside the REPLACEMENT of a re-rendered tile is expected, and says it was re-rendered', r.expected === true && r.rerendered === true);

r = record({ selector: SEL, armedOn: oldTile, clickedOn: stranger, live: [newTile, strangerTile], matching: [newTile] });
ok('a click on ANOTHER row stays a miss even after a re-render', r.expected === false && r.rerendered === true);

r = record({ selector: SEL, armedOn: oldTile, clickedOn: stranger, live: [oldTile, strangerTile] });
ok('a click beside a tile that is still in the page is a miss, not a re-render', r.expected === false && r.rerendered === false);

r = record({ selector: 'text=Langue', armedOn: oldTile, clickedOn: newLabel, live: [newTile] });
ok('a text= selector keeps its arm-time answer', r.expected === false && r.rerendered === false);

r = record({ selector: null, armedOn: null, clickedOn: label, live: [] });
ok('no expectation records no verdict', r.expected === null);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log('click-recorder-selftest: all checks passed');
