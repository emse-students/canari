import {
  callSocketQuery,
  withinDeadline,
  mintCallSocketTicket,
  mintMailRelayTicket,
  mintSocketTicket,
  mintSocketTicketFor,
} from './socketTicket';

/**
 * The client half of the single-use socket ticket (docs/wiki/services/socket-ticket.md): the mint
 * sends the access token as a bearer and the device in the body, answers the ticket on a 2xx, and on
 * ANY failure answers `undefined` after one WARN so the caller opens with the query token. It never
 * logs a ticket, and a failure is never a sign-out signal.
 */
describe('mintSocketTicket', () => {
  let logged: string[];

  beforeEach(() => {
    logged = [];
    for (const level of ['log', 'warn', 'debug', 'error'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map(String).join(' '));
      });
    }
  });
  afterEach(() => vi.restoreAllMocks());

  const answering = (status: number, body: unknown): typeof fetch =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('posts the device with the access token as a bearer and returns the ticket', async () => {
    const fetchImpl = answering(200, { ticket: 'tkt-secret', expiresIn: 30 });

    await expect(mintSocketTicket('access-1', 'dev-1', fetchImpl)).resolves.toBe('tkt-secret');

    const [url, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(String(url)).toMatch(/\/api\/auth\/socket-ticket$/);
    expect(init.method).toBe('POST');
    expect(init.headers.Authorization).toBe('Bearer access-1');
    expect(JSON.parse(init.body)).toEqual({ deviceId: 'dev-1' });
  });

  it.each([401, 403, 429, 503])('answers undefined with one warning on HTTP %i', async (status) => {
    const out = await mintSocketTicket('a', 'd', answering(status, { message: 'no' }));

    expect(out).toBeUndefined();
    expect(logged.filter((l) => l.includes(`HTTP ${status}`))).toHaveLength(1);
  });

  it('answers undefined on a transport failure, and says so', async () => {
    const fetchImpl = vi
      .fn()
      .mockRejectedValue(new TypeError('network down')) as unknown as typeof fetch;

    await expect(mintSocketTicket('a', 'd', fetchImpl)).resolves.toBeUndefined();
    expect(logged.some((l) => l.includes('request failed'))).toBe(true);
  });

  it('answers undefined for a body that carries no ticket', async () => {
    await expect(mintSocketTicket('a', 'd', answering(200, {}))).resolves.toBeUndefined();
    await expect(
      mintSocketTicket('a', 'd', answering(200, { ticket: '' }))
    ).resolves.toBeUndefined();
    await expect(
      mintSocketTicket('a', 'd', answering(200, { ticket: 7 }))
    ).resolves.toBeUndefined();
  });

  it('never writes the ticket or the access token to a log', async () => {
    await mintSocketTicket('access-secret', 'dev-1', answering(200, { ticket: 'tkt-secret' }));
    await mintSocketTicket('access-secret', 'dev-1', answering(500, { ticket: 'tkt-secret' }));

    expect(logged.join('\n')).not.toContain('tkt-secret');
    expect(logged.join('\n')).not.toContain('access-secret');
  });

  it('pairs the ticket with the device it was minted for', async () => {
    const out = await mintSocketTicketFor(
      { getDeviceId: () => 'dev-7' },
      'a',
      answering(200, { ticket: 't' })
    );

    expect(out).toEqual({ ticket: 't', deviceId: 'dev-7' });
    await expect(
      mintSocketTicketFor({ getDeviceId: () => 'dev-7' }, 'a', answering(500, {}))
    ).resolves.toBeUndefined();
  });
});

describe('mintMailRelayTicket', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks for the mail socket with no device and returns the ticket', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ticket: 'tkt-mail' }), { status: 200 })
    ) as unknown as typeof fetch;

    await expect(mintMailRelayTicket('acc', fetchImpl)).resolves.toBe('tkt-mail');

    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ sock: 'mail' });
    expect(init.headers.Authorization).toBe('Bearer acc');
  });

  it('answers undefined on a refusal, so the relay opens with the token', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const fetchImpl = vi.fn(
      async () => new Response('{}', { status: 429 })
    ) as unknown as typeof fetch;
    await expect(mintMailRelayTicket('acc', fetchImpl)).resolves.toBeUndefined();
  });
});

describe('mintCallSocketTicket', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks for the call socket with no device and returns the ticket', async () => {
    const fetchImpl = vi.fn(
      async () => new Response(JSON.stringify({ ticket: 'tkt-call' }), { status: 200 })
    ) as unknown as typeof fetch;

    await expect(mintCallSocketTicket('acc', fetchImpl)).resolves.toBe('tkt-call');

    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse(init.body)).toEqual({ sock: 'call' });
    expect(init.headers.Authorization).toBe('Bearer acc');
  });

  it('answers undefined on a refusal or a transport failure, never throws', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    const refused = vi.fn(
      async () => new Response('{}', { status: 503 })
    ) as unknown as typeof fetch;
    await expect(mintCallSocketTicket('acc', refused)).resolves.toBeUndefined();
    const down = vi.fn(async () => {
      throw new TypeError('network');
    }) as unknown as typeof fetch;
    await expect(mintCallSocketTicket('acc', down)).resolves.toBeUndefined();
  });
});

describe('callSocketQuery', () => {
  it('sends the ticket INSTEAD of the token, never both', () => {
    expect(callSocketQuery('a b', 'tok')).toBe('?ticket=a%20b');
  });

  it('falls back to the token only when there is no ticket', () => {
    expect(callSocketQuery(undefined, 'to k')).toBe('?token=to%20k');
  });

  it('sends nothing when there is neither, leaving the cookie to authenticate', () => {
    expect(callSocketQuery(undefined, undefined)).toBe('');
    expect(callSocketQuery('', '')).toBe('');
  });
});

describe('withinDeadline', () => {
  afterEach(() => vi.restoreAllMocks());

  it('gives up on a promise that never settles once the deadline has passed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await expect(
      withinDeadline(new Promise<string>(() => {}), Promise.resolve())
    ).resolves.toBeUndefined();
  });

  it('returns the value of a promise that settles before the deadline', async () => {
    await expect(withinDeadline(Promise.resolve('t'), new Promise(() => {}))).resolves.toBe('t');
  });

  it('is the promise itself with no deadline', async () => {
    await expect(withinDeadline(Promise.resolve('t'), undefined)).resolves.toBe('t');
  });
});

describe('the mint budget', () => {
  afterEach(() => vi.restoreAllMocks());

  const answer = () =>
    vi.fn(
      async () => new Response(JSON.stringify({ ticket: 't' }), { status: 200 })
    ) as unknown as typeof fetch;

  it.each([
    [undefined, 8000],
    [20000, 8000],
    [3000, 3000],
    [0, 1],
  ])('passes min(ceiling, budget) to the abort signal: budget %p -> %p ms', async (budget, ms) => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await mintCallSocketTicket('acc', answer(), budget);
    expect(timeout).toHaveBeenCalledWith(ms);
  });
});
