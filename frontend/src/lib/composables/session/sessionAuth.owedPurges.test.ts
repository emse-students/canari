import { readFileSync } from 'node:fs';

/**
 * Boot never waits on the network for the owed community purges (G-E10): they need the server's
 * membership listing, which a dead link holds for tens of seconds. The settle lives in the
 * communities listing (`useChannelWorkspaces`), against the answer that listing already fetched.
 * The placement is invisible to behavioural tests, so the source is pinned.
 */
describe('the owed community purges are settled by the listing, not by boot', () => {
  const login = readFileSync(new URL('./sessionAuth.ts', import.meta.url), 'utf8');
  const listing = readFileSync(
    new URL('../useChannelWorkspaces.svelte.ts', import.meta.url),
    'utf8'
  );

  it('loginImpl does not call the settle, and so cannot hold the inbound gate on a listing', () => {
    expect(login).not.toMatch(/settleOwedCommunityForgets\(/);
    expect(login).not.toMatch(/listUserWorkspaces\(/);
  });

  it('the communities listing settles against the answer it received', () => {
    expect(listing).toMatch(/settleOwedCommunityForgets\(async \(\) => heldIds, snapshot\)/);
    expect(listing).toMatch(
      /settleOwedForgetsAgainst\(\s*ctx,\s*backendWorkspaces,\s*epochAtRequest,\s*owedSnapshot\s*\)/
    );
  });
});

describe('the snapshot precedes the listing request', () => {
  it('the owed-purge snapshot is taken and awaited before listUserWorkspaces is called', () => {
    const listing = readFileSync(
      new URL('../useChannelWorkspaces.svelte.ts', import.meta.url),
      'utf8'
    );
    const snap = listing.indexOf('await snapshotOwedForgets()');
    const request = listing.indexOf('await service.listUserWorkspaces()');
    expect(snap).toBeGreaterThan(-1);
    expect(request).toBeGreaterThan(snap);
  });
});
