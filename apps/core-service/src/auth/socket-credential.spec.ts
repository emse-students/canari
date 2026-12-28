import { socketCredentialsOf } from './socket-credential';

describe('socketCredentialsOf', () => {
  it('reads the cookie', () => {
    expect(socketCredentialsOf({ canari_ws_token: 'c' }, '/api/ws')).toEqual(['c']);
  });

  it('reads the token query of a native socket', () => {
    expect(socketCredentialsOf(undefined, '/api/ws?token=q')).toEqual(['q']);
  });

  it('returns both when a request carries both, so neither can hide the other', () => {
    expect(socketCredentialsOf({ canari_ws_token: 'c' }, '/api/ws?token=q')).toEqual(['c', 'q']);
  });

  it('reads the ticket query of a native socket that sends a ticket instead of a token', () => {
    expect(socketCredentialsOf(undefined, '/api/ws?device_id=d&ticket=t')).toEqual(['t']);
  });

  it('carries nothing for a request with neither', () => {
    expect(socketCredentialsOf({}, '/api/ws')).toEqual([]);
    expect(socketCredentialsOf(undefined, undefined)).toEqual([]);
  });

  // nginx matches locations on the NORMALISED URI, the raw one is what X-Original-URI carries: none of
  // these may be told apart from the canonical path, or a suspended token walks through them.
  it.each([
    '/api//call?token=t',
    '/api/%63all?token=t',
    '/api/./call?token=t',
    '/api/x/../call?token=t',
    '/API/call?token=t',
    '/api/mail//relay?token=t',
    '/api/anything-at-all?token=t',
  ])('reads the query whatever the path looks like: %s', (uri) => {
    expect(socketCredentialsOf(undefined, uri)).toEqual(['t']);
  });

  it('takes the query from the first question mark, never from the path', () => {
    expect(socketCredentialsOf(undefined, '/api/a%3Ftoken=bad/call?token=t')).toEqual(['t']);
  });
});
