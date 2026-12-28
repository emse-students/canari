import { beforeEach, describe, expect, it, vi } from 'vitest';

const relayTransport = vi.fn();
vi.mock('./relayTransport', async (orig) => ({
  ...(await orig<typeof import('./relayTransport')>()),
  relayTransport: (...args: unknown[]) => relayTransport(...args),
}));
vi.mock('$lib/utils/tauriRuntime', () => ({ isTauriRuntime: () => false }));
vi.mock('$lib/stores/auth', () => ({ getToken: vi.fn() }));
vi.mock('./tauriSocketTransport', () => ({ tauriSocketTransport: vi.fn() }));
const mintMailRelayTicket = vi.fn();
vi.mock('$lib/mls-client/socketTicket', () => ({
  mintMailRelayTicket: (...args: unknown[]) => mintMailRelayTicket(...args),
}));
vi.mock('./tlsConnection', () => ({ connectTls: vi.fn(), loadMailTlsEngine: vi.fn() }));

import { platformTransport } from './connect';
import { MailTransportError } from './transport';

const handlers = { onBytes: vi.fn(), onEnd: vi.fn() };

describe('platformTransport on the web', () => {
  beforeEach(() => {
    relayTransport.mockReset();
    mintMailRelayTicket.mockReset();
    mintMailRelayTicket.mockResolvedValue(undefined);
    relayTransport.mockReturnValue(() => Promise.resolve({ send: vi.fn(), close: vi.fn() }));
  });

  it('sends a minted ticket INSTEAD of the token, and the token only when the mint failed', async () => {
    mintMailRelayTicket.mockResolvedValueOnce('tkt-1');
    const open = platformTransport('https://x.test', { token: () => Promise.resolve('acc-tok') });
    await open(handlers);
    await open(handlers);
    const [withTicket, withToken] = relayTransport.mock.calls.map((c) => c[0] as string);
    expect(withTicket).toContain('ticket=tkt-1');
    expect(withTicket).not.toContain('token=');
    expect(relayTransport.mock.calls[0][1]).toContain('ticket=***');
    expect(mintMailRelayTicket).toHaveBeenCalledWith('acc-tok');
    expect(withToken).toContain('token=acc-tok');
    expect(withToken).not.toContain('ticket=');
  });

  it('asks for the access token at EVERY open and carries it in the query', async () => {
    const tokens = ['first', 'second'];
    const open = platformTransport('https://x.test', {
      token: () => Promise.resolve(tokens.shift() as string),
      purpose: 'watch',
    });
    await open(handlers);
    await open(handlers);
    const urls = relayTransport.mock.calls.map((c) => c[0] as string);
    expect(urls[0]).toContain('token=first');
    expect(urls[1]).toContain('token=second');
    expect(urls[0]).toContain('use=watch');
    expect(relayTransport.mock.calls[0][1]).toContain('token=***');
    // One tag per socket, the same in the URL and handed to the transport for its end line.
    const tags = urls.map((u) => /cid=([0-9a-f]{6})/.exec(u)?.[1]);
    expect(tags[0]).toBeDefined();
    expect(tags[0]).not.toBe(tags[1]);
    expect(relayTransport.mock.calls[0][3]).toBe(tags[0]);
  });

  it('fails typed `unreachable` (nothing left) when there is no token to present', async () => {
    const open = platformTransport('https://x.test', {
      token: () => Promise.reject(new Error('session ended')),
    });
    await expect(open(handlers)).rejects.toMatchObject({
      constructor: MailTransportError,
      kind: 'unreachable',
    });
    expect(relayTransport).not.toHaveBeenCalled();
  });
});
