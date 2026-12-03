import { describe, it, expect } from 'vitest';
import {
  createInputWitness,
  noteInput,
  scriptedInput,
  TRUST_WINDOW_MS,
  UNTRUSTED_LIMIT,
  witnessDig,
} from './trust';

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
