// @vitest-environment happy-dom
import { describe, it, expect } from 'vitest';
import {
  INPUT_EVENTS,
  createInputWitness,
  pointerShape,
  noteInput,
  noteShape,
  CENTRED_LIMIT,
  TELEPORT_LIMIT,
  type PointerShape,
  scriptedInput,
  TRUST_WINDOW_MS,
  UNTRUSTED_LIMIT,
  witnessDig,
} from './trust';
import { createPointerTally, dominantPointer, notePress } from './playContext';

describe('a dig that no hand made', () => {
  it('is not counted when a trusted input came just before', () => {
    const w = createInputWitness();
    noteInput(w, true, 1000);
    witnessDig(w, 1000 + TRUST_WINDOW_MS);
    expect(w.unwitnessed).toBe(0);
  });

  it('is counted when the last trusted input is too old, or there never was one', () => {
    const w = createInputWitness();
    witnessDig(w, 50);
    noteInput(w, true, 100);
    witnessDig(w, 100 + TRUST_WINDOW_MS + 1);
    expect(w.unwitnessed).toBe(2);
  });

  it('ignores an event a script made', () => {
    const w = createInputWitness();
    noteInput(w, false, 100);
    witnessDig(w, 100);
    expect(w.unwitnessed).toBe(1);
  });

  it("makes the game a script's only from the limit, never for one slow first dig", () => {
    const w = createInputWitness();
    for (let i = 0; i < UNTRUSTED_LIMIT - 1; i++) witnessDig(w, i);
    expect(scriptedInput(w)).toBe(false);
    witnessDig(w, 99);
    expect(scriptedInput(w)).toBe(true);
  });

  it('is not a script when a hand keeps playing: every dig has a recent input behind it', () => {
    const w = createInputWitness();
    for (let t = 0; t < 60_000; t += 700) {
      noteInput(w, true, t);
      witnessDig(w, t + 40);
    }
    expect(scriptedInput(w)).toBe(false);
    expect(w.unwitnessed).toBe(0);
  });
});

const down = (x: number, y: number, centre: PointerShape['centre'] = null): PointerShape => ({
  type: 'pointerdown',
  pointerType: 'mouse',
  x,
  y,
  centre,
});
const move = (x: number, y: number): PointerShape => ({ ...down(x, y), type: 'pointermove' });

describe('the shape of a mouse press', () => {
  it('is a hand when the pointer moved there before each press', () => {
    const w = createInputWitness();
    for (let i = 0; i < 20; i++) {
      noteShape(w, true, move(10 + i * 30, 50));
      noteShape(w, true, down(10 + i * 30, 50));
    }
    expect(w.teleports).toBe(0);
    expect(scriptedInput(w)).toBe(false);
  });

  it('is a script when presses land far from the last pointer, with no move between', () => {
    const w = createInputWitness();
    noteShape(w, true, down(10, 10));
    for (let i = 1; i <= TELEPORT_LIMIT; i++) noteShape(w, true, down(10 + i * 40, 10));
    expect(w.teleports).toBe(TELEPORT_LIMIT);
    expect(scriptedInput(w)).toBe(true);
  });

  it('lets the same spot be pressed twice, and never judges the first press', () => {
    const w = createInputWitness();
    noteShape(w, true, down(10, 10));
    noteShape(w, true, down(12, 11));
    expect(w.teleports).toBe(0);
  });

  it('is a script after a run of dead-centre presses, and a scattered one resets the run', () => {
    const w = createInputWitness();
    const c = { x: 100, y: 100 };
    for (let i = 0; i < CENTRED_LIMIT - 1; i++) noteShape(w, true, down(100, 100, c));
    expect(scriptedInput(w)).toBe(false);
    noteShape(w, true, down(107, 95, c));
    expect(w.centred).toBe(0);
    for (let i = 0; i < CENTRED_LIMIT; i++) noteShape(w, true, down(100, 100, c));
    expect(scriptedInput(w)).toBe(true);
  });

  it('never judges touch, a script-made event or a target too large to have a middle', () => {
    const w = createInputWitness();
    for (let i = 0; i < 20; i++) {
      noteShape(w, true, { ...down(i * 99, 0, { x: i * 99, y: 0 }), pointerType: 'touch' });
      noteShape(w, false, down(i * 99, 0, { x: i * 99, y: 0 }));
      noteShape(w, true, move(i * 99, 0));
      noteShape(w, true, down(i * 99, 0, null));
    }
    expect(w.teleports).toBe(0);
    expect(scriptedInput(w)).toBe(false);
  });
});

describe('a game played with the keys A and Z (owner, 2026-12-17)', () => {
  const key = () => new KeyboardEvent('keydown', { key: 'a' });
  const hand = { trusted: true } as const;

  it('a keydown is a hand and is not a pointer: it has no shape, so no press is counted, teleported or centred', () => {
    expect(INPUT_EVENTS).toContain('keydown');
    expect(pointerShape(key())).toBeNull();
    const tally = createPointerTally();
    notePress(tally, hand.trusted, 'keydown', '');
    expect(dominantPointer(tally)).toBeNull();
  });

  it('a whole ranked game by keys (a trusted key before each dig, the mouse only moving) is judged as a hand', () => {
    const w = createInputWitness();
    let now = 0;
    for (let i = 0; i < 300; i++) {
      now += 400;
      noteInput(w, hand.trusted, now); // the keydown, seen at the window first
      noteShape(w, true, {
        type: 'pointermove',
        pointerType: 'mouse',
        x: i * 13,
        y: i * 7,
        centre: null,
      });
      witnessDig(w, now + 5);
    }
    expect(w.unwitnessed).toBe(0);
    expect(w.teleports).toBe(0);
    expect(w.centred).toBe(0);
    expect(scriptedInput(w)).toBe(false);
  });

  it('a script-dispatched (untrusted) keydown still counts as unwitnessed', () => {
    const w = createInputWitness();
    for (let i = 0; i < UNTRUSTED_LIMIT; i++) {
      noteInput(w, false, i * 100);
      witnessDig(w, i * 100 + 5);
    }
    expect(scriptedInput(w)).toBe(true);
  });
});
