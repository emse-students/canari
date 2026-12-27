import { describe, expect, it } from 'vitest';
import { matchRoute } from '../registry';
import './feed';

/** The feed page asks the "seen up to" date at mount; an unanswered demo request leaves the feed unsettled (the demo shots). */
describe("the demo answers the feed page's seen-up-to calls", () => {
  const ask = (method: string, body: unknown = null) => {
    const req = { method, path: '/api/posts/me/seen-up-to', query: new URLSearchParams(), body };
    const hit = matchRoute(req);
    return hit ? hit.route.handle(req, hit.params) : undefined;
  };

  it('has no date yet, and echoes a write', () => {
    expect(ask('GET')).toEqual({ seenUpTo: null });
    expect(ask('PUT', { seenUpTo: 1700000000000 })).toEqual({ seenUpTo: 1700000000000 });
  });
});
