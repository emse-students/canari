/**
 * Pins `startpoint.mjs`: the decisions of the one named starting point, and its loop, over injected
 * effects - no browser, no rig, no `names.mjs`.
 *
 *   bun archive/startpoint-selftest.mjs
 */
import { MAX_ROUNDS, STATE_PROBE, divergences, planStart, startAt } from '../startpoint.mjs';

let failures = 0;
const check = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${same ? 'ok  ' : 'FAIL'} ${label}`);
  if (!same) {
    failures++;
    console.log(`  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
  }
};

const GOOD = { path: '/chat', locked: 'unlocked', composer: true, overlays: 0 };

// --- the probe reads the five facts structurally -------------------------------------------------
check('the probe reads the gate by the shared expression, not by page text', STATE_PROBE.includes('#encryption-pin') && !STATE_PROBE.includes('innerText.indexOf('), true);
check('the probe counts overlays other than the PIN gate', STATE_PROBE.includes("'PIN de chiffrement') === -1") && STATE_PROBE.includes('overlayLabels'), true);

// --- divergences --------------------------------------------------------------------------------
check('the good state diverges from nothing', divergences(GOOD), []);
check('signed out is named first', divergences({ ...GOOD, path: '/login', locked: 'signedOut' })[0], 'signedOut');
check('a stale bundle is a divergence only when told', divergences(GOOD, { onDeployment: false }), ['staleBundle']);
check('a gate up is a divergence', divergences({ ...GOOD, locked: 'LOCKED' }), ['gateUp']);
check('an open overlay is a divergence', divergences({ ...GOOD, overlays: 2 }), ['overlayOpen']);
check('another route is a divergence', divergences({ ...GOOD, path: '/settings' }), ['wrongRoute']);
check('an unmounted chat is a divergence', divergences({ ...GOOD, composer: false }), ['notMounted']);
check('a conversation route counts as /chat', divergences({ ...GOOD, path: '/chat/abc' }), []);
check('/chatty is not /chat', divergences({ ...GOOD, path: '/chatty' }), ['wrongRoute']);

// --- the plan: ONE next repair, in a fixed order -------------------------------------------------
check('satisfied: nothing is done', planStart(GOOD, { isPhone: false }).act, 'none');
check('signed out is refused, never repaired', planStart({ ...GOOD, path: '/login', locked: 'signedOut' }, { isPhone: false }).act, 'refuse');
check('a stale web bundle is reloaded BEFORE the pin (the gate returns after a reload)', planStart({ ...GOOD, locked: 'LOCKED' }, { isPhone: false, onDeployment: false }).act, 'reload');
check('a phone is never judged on bundle staleness', planStart(GOOD, { isPhone: true, onDeployment: false }).act, 'none');
check('the PIN is typed only when the gate is up', planStart({ ...GOOD, locked: 'LOCKED' }, { isPhone: false }).act, 'pin');
check('the PIN is NOT typed when it is not', planStart({ ...GOOD, overlays: 1 }, { isPhone: false }).act, 'overlays');
check('an overlay names what it erases', planStart({ ...GOOD, overlays: 2 }, { isPhone: false }).erases, '2 open dialog(s)');
check('and the dialogs by label when the probe read them', planStart({ ...GOOD, overlays: 2, overlayLabels: ['Nouvelle discussion', 'Confirmer'] }, { isPhone: false }).erases, '2 open dialog(s): Nouvelle discussion | Confirmer');
check('the probe is a well-formed expression', (() => { try { new Function('return ' + STATE_PROBE); return true; } catch { return false; } })(), true);
check('the gate comes before overlays', planStart({ ...GOOD, locked: 'LOCKED', overlays: 1 }, { isPhone: false }).act, 'pin');
check('a wrong route is repaired by the route step', planStart({ ...GOOD, path: '/settings' }, { isPhone: false }).act, 'route');
check('an unmounted web chat is a logged reload', planStart({ ...GOOD, composer: false }, { isPhone: false }).act, 'reload');
check('an unmounted PHONE chat is refused, never reloaded', planStart({ ...GOOD, composer: false }, { isPhone: true }).act, 'refuse');

// --- the loop ------------------------------------------------------------------------------------
/** A fake client: `state` mutates as the effects run, `calls` records what was done. */
function fake(initial, { stale = false, stuck = null } = {}) {
  const w = { state: { ...initial }, stale, calls: [] };
  const fx = {
    read: async () => ({ ...w.state }),
    onDeployment: async () => !w.stale,
    reload: async () => {
      w.calls.push('reload');
      w.stale = false;
      w.state = { ...w.state, locked: 'LOCKED', composer: false };
    },
    pin: async () => {
      w.calls.push('pin');
      w.state = { ...w.state, locked: 'unlocked', composer: w.state.path.startsWith('/chat') };
    },
    overlays: async () => {
      w.calls.push('overlays');
      if (stuck !== 'overlays') w.state = { ...w.state, overlays: 0 };
    },
    route: async () => {
      w.calls.push('route');
      w.state = { ...w.state, path: '/chat', composer: w.state.locked === 'unlocked' };
    },
  };
  return { w, fx };
}
const quiet = { log: () => {} };

{
  const { w, fx } = fake(GOOD);
  const r = await startAt({}, { isPhone: false, effects: fx, ...quiet });
  check('already satisfied: ok and NOTHING touched', [r.ok, w.calls, r.repairs.length], [true, [], 0]);
}
{
  const { w, fx } = fake({ ...GOOD, locked: 'LOCKED', composer: false });
  const r = await startAt({}, { isPhone: false, effects: fx, ...quiet });
  check('a gate up: the pin is typed once and the client ends ok', [r.ok, w.calls], [true, ['pin']]);
}
{
  const { w, fx } = fake({ path: '/settings', locked: 'unlocked', composer: false, overlays: 1 });
  const r = await startAt({}, { isPhone: false, effects: fx, ...quiet });
  check('overlay then route, in that order', [r.ok, w.calls], [true, ['overlays', 'route']]);
}
{
  const { w, fx } = fake(GOOD, { stale: true });
  const r = await startAt({}, { isPhone: false, effects: fx, ...quiet });
  check('stale bundle: reload, then the gate it brings back is passed', [r.ok, w.calls], [true, ['reload', 'pin']]);
}
{
  const { w, fx } = fake({ ...GOOD, path: '/login', locked: 'signedOut', composer: false });
  const r = await startAt({}, { isPhone: false, effects: fx, ...quiet });
  check('signed out: refused with the reason, nothing done', [r.ok, w.calls, typeof r.refused], [false, [], 'string']);
}
{
  const { w, fx } = fake({ ...GOOD, overlays: 1 }, { stuck: 'overlays' });
  const lines = [];
  const r = await startAt({}, { isPhone: false, effects: fx, log: (l) => lines.push(l) });
  check('a repair that does not take ends NOT ok, bounded', [r.ok, w.calls.length], [false, MAX_ROUNDS]);
  check('and the result says it did not settle', /did not settle/.test(r.refused), true);
  check('every repair says what it erases BEFORE doing it', lines.filter((l) => l.includes('REPAIR overlays')).length, MAX_ROUNDS);
}
{
  const { w, fx } = fake({ ...GOOD, path: '/settings', composer: false }, { stale: true });
  const r = await startAt({}, { isPhone: true, effects: fx, ...quiet });
  check('a phone off /chat is repaired by the in-app route, never a reload', [r.ok, w.calls], [true, ['route']]);
}

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall good');
process.exit(failures ? 1 : 0);
