#!/usr/bin/env bun
/**
 * THE SLOT CAPACITY IS A DETERMINISTIC FUNCTION OF THE HARDWARE, AND ONLY EVER 1 TO MAX_CAPACITY.
 * Usage: bun .github/scripts/tests/slot-capacity.test.mjs
 */
import assert from 'node:assert/strict';
import { MAX_CAPACITY, slotCapacity, slotNames } from '../lib/slot-capacity.mjs';

const GIB = 2 ** 30;
let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (e) {
    failures++;
    console.log(`  FAIL  ${name}\n        ${e.message}`);
  }
}

console.log('slot capacity');
check('the owner workstation (16 cores, 31 GiB) gets two slots', () =>
  assert.equal(slotCapacity({ cores: 16, totalMemBytes: 31 * GIB }), 2));
check('8 cores get one slot: a second pool would halve the first', () =>
  assert.equal(slotCapacity({ cores: 8, totalMemBytes: 64 * GIB }), 1));
check('16 GiB of RAM gets one slot even on many cores', () =>
  assert.equal(slotCapacity({ cores: 32, totalMemBytes: 16 * GIB }), 1));
check('a huge machine is capped at MAX_CAPACITY', () =>
  assert.equal(slotCapacity({ cores: 128, totalMemBytes: 512 * GIB }), MAX_CAPACITY));
check('a tiny machine still gets one slot', () =>
  assert.equal(slotCapacity({ cores: 2, totalMemBytes: 4 * GIB }), 1));
check('the same hardware always gives the same answer', () => {
  const m = { cores: 16, totalMemBytes: 31 * GIB };
  assert.equal(slotCapacity(m), slotCapacity({ ...m }));
});
check('the env override wins, in both directions', () => {
  const m = { cores: 16, totalMemBytes: 31 * GIB };
  assert.equal(slotCapacity({ ...m, env: { CANARI_MACHINE_SLOT_CAPACITY: '1' } }), 1);
  assert.equal(slotCapacity({ ...m, env: { CANARI_MACHINE_SLOT_CAPACITY: '3' } }), 3);
});
check('a bad override is refused, not ignored', () => {
  const m = { cores: 16, totalMemBytes: 31 * GIB };
  assert.throws(() => slotCapacity({ ...m, env: { CANARI_MACHINE_SLOT_CAPACITY: '0' } }));
  assert.throws(() => slotCapacity({ ...m, env: { CANARI_MACHINE_SLOT_CAPACITY: 'two' } }));
});
check('slot 0 keeps the historical name, the others are suffixed', () =>
  assert.deepEqual(slotNames('canari-machine-slot', 3), [
    'canari-machine-slot',
    'canari-machine-slot-1',
    'canari-machine-slot-2',
  ]));

process.exit(failures ? 1 : 0);
