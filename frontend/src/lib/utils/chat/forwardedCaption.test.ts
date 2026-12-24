import { describe, it, expect } from 'vitest';
import { forwardedCaption } from './forwardedCaption';

describe('forwardedCaption', () => {
  it('own message: you forwarded', () => {
    expect(forwardedCaption({ headerShown: false, isOwn: true, senderName: 'Alice' })).toBe(
      'Tu as transféré un message'
    );
  });

  it('header shown: the name is not repeated', () => {
    const out = forwardedCaption({ headerShown: true, isOwn: false, senderName: 'Alice' });
    expect(out).toBe('Message transféré');
    expect(out).not.toContain('Alice');
  });

  it('no header: names the forwarder', () => {
    expect(forwardedCaption({ headerShown: false, isOwn: false, senderName: 'Alice' })).toBe(
      'Alice a transféré un message'
    );
  });

  it('no header and no known name: the name-less line', () => {
    expect(forwardedCaption({ headerShown: false, isOwn: false, senderName: ' ' })).toBe(
      'Message transféré'
    );
  });
});
