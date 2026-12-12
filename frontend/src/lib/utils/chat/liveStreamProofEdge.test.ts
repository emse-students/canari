import { describe, expect, it } from 'vitest';
import { createLiveStreamProofEdge } from './liveStreamProofEdge';

describe('createLiveStreamProofEdge', () => {
  it('fires on a first reading that is already up and signed in (remount with a connected socket)', () => {
    const edge = createLiveStreamProofEdge();
    expect(edge.observe(true, true)).toBe(true);
    expect(edge.observe(true, true)).toBe(false);
  });

  it('does not fire while the stream is down or the account is signed out', () => {
    const edge = createLiveStreamProofEdge();
    expect(edge.observe(false, true)).toBe(false);
    expect(edge.observe(true, false)).toBe(false);
  });

  it('fires when the login lands with the stream already up, and on every return of the stream', () => {
    const edge = createLiveStreamProofEdge();
    edge.observe(true, false);
    expect(edge.observe(true, true)).toBe(true);
    expect(edge.observe(false, true)).toBe(false);
    expect(edge.observe(true, true)).toBe(true);
  });
});
