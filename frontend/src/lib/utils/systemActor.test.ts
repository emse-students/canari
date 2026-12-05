import { describe, it, expect } from 'vitest';
import { CANARI_MARK_SRC, SYSTEM_ACTOR_ID, isSystemActorId } from './systemActor';

describe('isSystemActorId', () => {
  it('names the system sentinel, whatever its case or padding', () => {
    expect(isSystemActorId(SYSTEM_ACTOR_ID)).toBe(true);
    expect(isSystemActorId('System')).toBe(true);
    expect(isSystemActorId(' system ')).toBe(true);
  });

  it('refuses a user id, an empty id and nothing', () => {
    expect(isSystemActorId('3f2a9c10-aaaa-bbbb-cccc-000000000001')).toBe(false);
    expect(isSystemActorId('')).toBe(false);
    expect(isSystemActorId(null)).toBe(false);
    expect(isSystemActorId(undefined)).toBe(false);
  });

  it('draws the one Canari drawing', () => {
    expect(CANARI_MARK_SRC).toBe('/favicon.svg');
  });
});
