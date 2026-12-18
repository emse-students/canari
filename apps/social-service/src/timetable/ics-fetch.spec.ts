import { Logger } from '@nestjs/common';
import { Readable } from 'node:stream';
import {
  IcsFetchError,
  type IcsHop,
  type IcsTransport,
  fetchIcs,
  httpsTransport,
  isIcsContentType,
} from './ics-fetch';
import { PrivateAddressError } from '../common/ssrf-guard';
import { HostLimiter } from './host-limiter';

const TOKEN = 'fictional-token-1111';
const URL_OK = `https://portal.example.org/ics/${TOKEN}.ics`;
const CAL = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nEND:VCALENDAR\r\n';

function hop(
  status: number,
  body: string | Buffer[] = CAL,
  headers: Record<string, string> = { 'content-type': 'text/calendar; charset=utf-8' }
): IcsHop {
  const chunks = typeof body === 'string' ? [Buffer.from(body)] : body;
  const stream = Readable.from(chunks);
  return { status, headers, body: stream, destroy: () => stream.destroy() };
}

const publicHost = async (): Promise<void> => undefined;

let logged: string[];
beforeEach(() => {
  logged = [];
  for (const level of ['log', 'warn', 'error', 'debug'] as const) {
    jest.spyOn(Logger.prototype, level).mockImplementation((...args: unknown[]) => {
      logged.push(String(args[0]));
    });
  }
});
afterEach(() => jest.restoreAllMocks());

async function kindOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'resolved';
  } catch (e) {
    return e instanceof IcsFetchError ? e.kind : `other:${String(e)}`;
  }
}

describe('fetchIcs', () => {
  it('returns the calendar text of a 200 with a calendar content type', async () => {
    const transport: IcsTransport = async () => hop(200);
    await expect(fetchIcs(URL_OK, { transport, assertHost: publicHost })).resolves.toContain(
      'BEGIN:VCALENDAR'
    );
  });

  it('rewrites webcal:// to https before the request', async () => {
    const transport = jest.fn<ReturnType<IcsTransport>, Parameters<IcsTransport>>(async () =>
      hop(200)
    );
    await fetchIcs(`webcal://portal.example.org/ics/${TOKEN}.ics`, {
      transport,
      assertHost: publicHost,
    });
    expect(transport.mock.calls[0][0].protocol).toBe('https:');
  });

  it('refuses plain http and never calls the transport', async () => {
    const transport = jest.fn(async () => hop(200));
    expect(
      await kindOf(
        fetchIcs('http://portal.example.org/a.ics', { transport, assertHost: publicHost })
      )
    ).toBe('refused');
    expect(transport).not.toHaveBeenCalled();
  });

  it('refuses a host that resolves to a private address, before any request', async () => {
    const transport = jest.fn(async () => hop(200));
    const assertHost = async (): Promise<void> => {
      throw new PrivateAddressError('portal.example.org');
    };
    expect(await kindOf(fetchIcs(URL_OK, { transport, assertHost }))).toBe('refused');
    expect(transport).not.toHaveBeenCalled();
  });

  it('refuses a redirect to a private address (the target is judged like the first link)', async () => {
    const seen: string[] = [];
    const assertHost = async (host: string): Promise<void> => {
      seen.push(host);
      if (host === '169.254.169.254') throw new PrivateAddressError(host);
    };
    const transport: IcsTransport = async (url) =>
      url.hostname === 'portal.example.org'
        ? hop(302, '', { location: 'https://169.254.169.254/latest/meta-data' })
        : hop(200);
    expect(await kindOf(fetchIcs(URL_OK, { transport, assertHost }))).toBe('refused');
    expect(seen).toEqual(['portal.example.org', '169.254.169.254']);
  });

  it('refuses a redirect to http', async () => {
    const transport: IcsTransport = async () =>
      hop(301, '', { location: 'http://portal.example.org/a.ics' });
    expect(await kindOf(fetchIcs(URL_OK, { transport, assertHost: publicHost }))).toBe('refused');
  });

  it('follows a redirect between public hosts, and stops after three', async () => {
    let n = 0;
    const once: IcsTransport = async (url) =>
      url.hostname === 'portal.example.org'
        ? hop(302, '', { location: 'https://cdn.example.org/x.ics' })
        : hop(200);
    await expect(fetchIcs(URL_OK, { transport: once, assertHost: publicHost })).resolves.toContain(
      'VCALENDAR'
    );
    const loop: IcsTransport = async () => {
      n += 1;
      return hop(302, '', { location: `https://portal.example.org/${n}.ics` });
    };
    expect(await kindOf(fetchIcs(URL_OK, { transport: loop, assertHost: publicHost }))).toBe(
      'bad_status'
    );
    expect(n).toBe(4);
  });

  it('refuses an HTML answer (content type) and a text body that is no calendar', async () => {
    const html: IcsTransport = async () =>
      hop(200, '<html></html>', { 'content-type': 'text/html' });
    expect(await kindOf(fetchIcs(URL_OK, { transport: html, assertHost: publicHost }))).toBe(
      'not_ics'
    );
    const plain: IcsTransport = async () => hop(200, 'hello', { 'content-type': 'text/plain' });
    expect(await kindOf(fetchIcs(URL_OK, { transport: plain, assertHost: publicHost }))).toBe(
      'not_ics'
    );
  });

  it('answers a status that is not 200 as bad_status', async () => {
    const transport: IcsTransport = async () => hop(403, '');
    expect(await kindOf(fetchIcs(URL_OK, { transport, assertHost: publicHost }))).toBe(
      'bad_status'
    );
  });

  it('cuts a body over the size cap and destroys the transfer', async () => {
    const big = [Buffer.alloc(600), Buffer.alloc(600)];
    let destroyed = false;
    const transport: IcsTransport = async () => {
      const h = hop(200, big);
      return {
        ...h,
        destroy: () => {
          destroyed = true;
          h.destroy();
        },
      };
    };
    expect(
      await kindOf(fetchIcs(URL_OK, { transport, assertHost: publicHost, maxBytes: 1000 }))
    ).toBe('too_large');
    expect(destroyed).toBe(true);
  });

  it('gives up at the deadline', async () => {
    const transport: IcsTransport = (_url, signal) =>
      new Promise((_resolve, reject) =>
        signal.addEventListener('abort', () => reject(new Error('aborted')))
      );
    expect(
      await kindOf(fetchIcs(URL_OK, { transport, assertHost: publicHost, budgetMs: 20 }))
    ).toBe('timeout');
  });

  it('bounds the pre-flight DNS by the same deadline: a resolver that never answers is a timeout', async () => {
    const transport = jest.fn(async () => hop(200));
    const neverAnswers = (): Promise<void> => new Promise(() => undefined);
    expect(
      await kindOf(
        fetchIcs(URL_OK, {
          transport,
          assertHost: neverAnswers,
          budgetMs: 20,
          limiter: new HostLimiter(),
        })
      )
    ).toBe('timeout');
    expect(transport).not.toHaveBeenCalled();
  });

  it('does not read a host that is at its global cap, and frees the slot after a read', async () => {
    const limiter = new HostLimiter(1, 100, 10);
    const transport = jest.fn(async () => hop(200));
    const held = limiter.acquire('portal.example.org');
    expect(await kindOf(fetchIcs(URL_OK, { transport, assertHost: publicHost, limiter }))).toBe(
      'unreachable'
    );
    expect(transport).not.toHaveBeenCalled();
    expect(logged.some((l) => l.includes('global cap'))).toBe(true);
    held?.();
    await fetchIcs(URL_OK, { transport, assertHost: publicHost, limiter });
    await fetchIcs(URL_OK, { transport, assertHost: publicHost, limiter });
    expect(transport).toHaveBeenCalledTimes(2);
  });

  it('maps a connect-time block to refused and any other transport failure to unreachable', async () => {
    const blocked: IcsTransport = async () => {
      throw Object.assign(new Error('x'), { code: 'ESSRFBLOCKED' });
    };
    expect(await kindOf(fetchIcs(URL_OK, { transport: blocked, assertHost: publicHost }))).toBe(
      'refused'
    );
    const reset: IcsTransport = async () => {
      throw Object.assign(new Error(`socket hang up ${URL_OK}`), { code: 'ECONNRESET' });
    };
    expect(await kindOf(fetchIcs(URL_OK, { transport: reset, assertHost: publicHost }))).toBe(
      'unreachable'
    );
  });

  it('NEVER logs the link, its path or its token, whatever fails', async () => {
    const failures: IcsTransport[] = [
      async () => hop(500, ''),
      async () => hop(200, '<html>', { 'content-type': 'text/html' }),
      async () => hop(302, '', { location: `https://169.254.169.254/${TOKEN}` }),
      async () => {
        throw Object.assign(new Error(`boom ${URL_OK}`), { code: 'ECONNRESET' });
      },
    ];
    for (const transport of failures) {
      await kindOf(
        fetchIcs(URL_OK, {
          transport,
          assertHost: async (h) => {
            if (h === '169.254.169.254') throw new PrivateAddressError(h);
          },
        })
      );
    }
    await kindOf(
      fetchIcs(`http://portal.example.org/${TOKEN}`, {
        transport: failures[0],
        assertHost: publicHost,
      })
    );
    expect(logged.length).toBeGreaterThan(3);
    for (const line of logged) {
      expect(line).not.toContain(TOKEN);
      expect(line).not.toContain('/ics/');
    }
  });
});

describe('the real transport', () => {
  it('cannot be aimed at loopback by name: the connect-time lookup blocks it', async () => {
    await expect(
      httpsTransport(new URL('https://localhost/a.ics'), new AbortController().signal)
    ).rejects.toMatchObject({
      code: 'ESSRFBLOCKED',
    });
  });
});

describe('isIcsContentType', () => {
  it('accepts calendar types and an absent header, refuses html and json', () => {
    expect(isIcsContentType('text/calendar; charset=utf-8')).toBe(true);
    expect(isIcsContentType('application/octet-stream')).toBe(true);
    expect(isIcsContentType(undefined)).toBe(true);
    expect(isIcsContentType('text/html')).toBe(false);
    expect(isIcsContentType('application/json')).toBe(false);
  });
});
