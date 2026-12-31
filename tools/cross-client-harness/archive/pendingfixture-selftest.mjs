/**
 * Pins `pendingfixture.mjs`: what the "owed a Welcome" fixture arms, what it reports, and when a
 * window counts as a window. `armFault` is injected - no browser, no rig.
 *
 *   bun archive/pendingfixture-selftest.mjs
 */
import { HOLD_RULE, holdOwed, windowVerdict, withHold } from '../pendingfixture.mjs';
import { parseFault } from '../fault.mjs';

let failures = 0;
const check = (label, actual, expected) => {
  const same = JSON.stringify(actual) === JSON.stringify(expected);
  console.log(`${same ? 'ok  ' : 'FAIL'} ${label}`);
  if (!same) {
    failures++;
    console.log(`  expected ${JSON.stringify(expected)}\n  actual   ${JSON.stringify(actual)}`);
  }
};

// The rule is the commit POST, held with NO count (an Add can be followed by a refresh commit).
check('the rule holds the commit POST only', [HOLD_RULE.match, HOLD_RULE.method], ['/api/mls/commit', 'POST']);
const parsed = parseFault(HOLD_RULE.fault);
check('and `hold` is a request-stage mode with no count limit', [parsed.mode, parsed.times === Infinity || parsed.times === undefined], ['hold', true]);

// --- holdOwed over a fake armFault ---------------------------------------------------------------
function fakeArm() {
  const armed = [];
  const arm = async (cx, rules) => {
    const f = { cx, rules, fireds: 0, disarmed: 0 };
    armed.push(f);
    return { fired: () => f.fireds, disarm: async () => { f.disarmed++; } };
  };
  return { armed, arm };
}
const quiet = () => {};
{
  const { armed, arm } = fakeArm();
  const h = await holdOwed({ W1: 'cx1', A1: 'cx2' }, { arm, log: quiet });
  check('it arms every named client with the hold rule', armed.map((a) => [a.cx, a.rules[0].fault]), [['cx1', 'hold'], ['cx2', 'hold']]);
  check('nothing held yet', h.heldCounts(), { W1: 0, A1: 0 });
  armed[1].fireds = 2;
  check('held counts follow what CDP reported', h.heldCounts(), { W1: 0, A1: 2 });
  check('awaitHeld names the client that holds one', await h.awaitHeld(1, 1000), 'A1');
  check('awaitHeld gives up with null, never a fake', await h.awaitHeld(3, 300), null);
  await h.release();
  await h.release();
  check('release disarms each client exactly once, however often it is called', armed.map((a) => a.disarmed), [1, 1]);
}
{
  const { arm } = fakeArm();
  let threw = false;
  try {
    await holdOwed({}, { arm, log: quiet });
  } catch {
    threw = true;
  }
  check('holding nobody is refused: no window could exist', threw, true);
}

// --- withHold: the hold is let go on EVERY path -----------------------------------------------------
{
  const { armed, arm } = fakeArm();
  const h = await holdOwed({ W1: 'cx1' }, { arm, log: quiet });
  let caught = null;
  try {
    await withHold(h, async () => {
      throw new Error('row body blew up');
    }, quiet);
  } catch (e) {
    caught = e.message;
  }
  check('a throwing body still releases the hold, and its error is not masked', [armed[0].disarmed, caught], [1, 'row body blew up']);
  const { armed: a2, arm: arm2 } = fakeArm();
  const h2 = await holdOwed({ W1: 'cx1' }, { arm: arm2, log: quiet });
  check('a returning body releases too and passes its value through', [await withHold(h2, async () => 42, quiet), a2[0].disarmed], [42, 1]);
  check('no hold (fixture not asked for) just runs the body', await withHold(null, async () => 'x', quiet), 'x');
  const failing = { release: async () => { throw new Error('release boom'); } };
  const lines = [];
  check('a failing release is logged, never thrown over the body', [await withHold(failing, async () => 'ok', (l) => lines.push(l)), lines.length], ['ok', 1]);
}

// --- windowVerdict -------------------------------------------------------------------------------
check('pending with a commit held is a window', windowVerdict({ status: 'pending', heldTotal: 1 }).opened, true);
check('no row yet with a commit held is a window', windowVerdict({ status: null, heldTotal: 2 }).opened, true);
check('ACTIVE is never a window, whatever was held', windowVerdict({ status: 'active', heldTotal: 3 }).opened, false);
check('nothing held is never a window', windowVerdict({ status: 'pending', heldTotal: 0 }).opened, false);
check('the refusal says which premise failed', /already active/.test(windowVerdict({ status: 'active', heldTotal: 1 }).reason), true);

console.log(failures ? `\n${failures} FAILURE(S)` : '\nall good');
process.exit(failures ? 1 : 0);
