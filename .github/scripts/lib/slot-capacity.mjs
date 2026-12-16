/**
 * HOW MANY HEAVY CHECKS THIS MACHINE MAY RUN AT ONCE, AND WHERE EACH SLOT LIVES.
 *
 * Pure functions, shared by `machine-slot.mjs` (the holder) and its self-test. The capacity is a
 * function of the hardware and nothing else - no clock, no load reading - so two sessions on one
 * machine always agree on it.
 *
 * THE RULE (owner, 2026-12-16): two heavy checks at once when the machine can take it. A heavy check
 * is a vitest run that sizes its pool from the cores (`cores - 1` threads), so a second one on top
 * of the first is about 2x oversubscription. The 2026-11-22 reading that created the slot saw five
 * of them stall a 16-thread machine (run queue 69-92, paging); two is the measured-safe next step
 * on a machine with at least CORES_PER_SLOT logical cores and MEM_GIB_PER_SLOT GiB of RAM for each
 * slot, and one otherwise. MAX_CAPACITY is the ceiling whatever the hardware.
 * Measured on the owner's workstation: 16 logical cores (8 physical), 31 GiB -> capacity 2.
 */

/** Logical cores one holder needs to itself: its pool uses `cores - 1`, a second holder halves it. */
export const CORES_PER_SLOT = 8;
/** RAM one holder (a vitest pool, a cargo build or svelte-check) may take, in GiB. */
export const MEM_GIB_PER_SLOT = 12;
/** Never more than this many at once: the 2026-11-22 saturation began at five. */
export const MAX_CAPACITY = 2;

/**
 * The number of slots, at least 1. `CANARI_MACHINE_SLOT_CAPACITY` (a positive integer) overrides
 * the derived value, for a machine whose owner measured otherwise and for the self-test.
 * @param {{cores: number, totalMemBytes: number, env?: Record<string, string | undefined>}} machine
 */
export function slotCapacity({ cores, totalMemBytes, env = {} }) {
  const forced = env.CANARI_MACHINE_SLOT_CAPACITY;
  if (forced !== undefined && forced !== '') {
    const n = Number(forced);
    if (Number.isInteger(n) && n >= 1) return n;
    throw new Error(`CANARI_MACHINE_SLOT_CAPACITY must be a positive integer, got '${forced}'`);
  }
  const byCores = Math.floor(cores / CORES_PER_SLOT);
  const byMemory = Math.floor(totalMemBytes / 2 ** 30 / MEM_GIB_PER_SLOT);
  return Math.max(1, Math.min(MAX_CAPACITY, byCores, byMemory));
}

/**
 * The address of slot <index> out of <name>. Slot 0 keeps the historical name, so a checkout still
 * carrying the one-slot script competes for slot 0 only and the total can never exceed the
 * capacity of the newest script.
 */
export function slotNames(name, capacity) {
  return Array.from({ length: capacity }, (_, i) => (i === 0 ? name : `${name}-${i}`));
}
