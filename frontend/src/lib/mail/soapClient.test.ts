import { describe, expect, it, vi } from 'vitest';
import { FakeStream } from '../../test/mailFakes';
import {
  MAIL_HOST,
  ZimbraFault,
  ZimbraSoapClient,
  ZimbraHttpRefusal,
  ZimbraUnreadableAnswer,
  readSoapAnswer,
  soapEnvelope,
} from './soapClient';
import { CAP_FIRST_MS, RelayRefusalGate } from './relayRefusalGate';
import { MailTransportError } from './transport';
import type { HttpRequest } from './http1';

const utf8 = (s: string) => new TextEncoder().encode(s);

/** Zimbra's answer to an unauthenticated GetInfo, as partage.emse.fr sends it (shape only). */
const AUTH_REQUIRED = JSON.stringify({
  Header: { context: { _jsns: 'urn:zimbra' } },
  Body: {
    Fault: {
      Code: { Value: 'soap:Sender' },
      Reason: { Text: 'no valid authtoken present' },
      Detail: { Error: { Code: 'service.AUTH_REQUIRED', _jsns: 'urn:zimbra' } },
    },
  },
  _jsns: 'urn:zimbraSoap',
});

function answer(status: number, json: string): string {
  const body = utf8(json);
  return `HTTP/1.1 ${status} X\r\nContent-Length: ${body.length}\r\n\r\n${json}`;
}

describe('readSoapAnswer', () => {
  it('types a fault by its Detail code, whatever the HTTP status', () => {
    try {
      readSoapAnswer(500, utf8(AUTH_REQUIRED));
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(ZimbraFault);
      expect((err as ZimbraFault).code).toBe('service.AUTH_REQUIRED');
      expect((err as ZimbraFault).status).toBe(500);
    }
  });

  it("answers a success's Body", () => {
    const body = readSoapAnswer(200, utf8('{"Body":{"GetInfoResponse":{"name":"x"}}}'));
    expect(body).toEqual({ GetInfoResponse: { name: 'x' } });
  });

  it('calls an HTML page, invalid UTF-8 or a non-200 without a fault unreadable', () => {
    expect(() => readSoapAnswer(502, utf8('<html>Bad gateway</html>'))).toThrow(
      ZimbraUnreadableAnswer
    );
    expect(() => readSoapAnswer(200, new Uint8Array([0x7b, 0xff, 0x7d]))).toThrow(
      ZimbraUnreadableAnswer
    );
    expect(() => readSoapAnswer(503, utf8('{"Body":{}}'))).toThrow(ZimbraUnreadableAnswer);
  });

  it('calls a 4xx without a fault a REFUSAL in front of Zimbra, never an unreadable answer', () => {
    expect(() => readSoapAnswer(413, utf8('<html>Request Entity Too Large</html>'))).toThrow(
      ZimbraHttpRefusal
    );
    expect(() => readSoapAnswer(429, utf8('{"Body":{}}'))).toThrow(ZimbraHttpRefusal);
    // A fault is a fault, whatever the status.
    expect(() =>
      readSoapAnswer(400, utf8('{"Body":{"Fault":{"Detail":{"Error":{"Code":"mail.X"}}}}}'))
    ).toThrow(ZimbraFault);
  });
});

describe('what a failure may carry into a log', () => {
  it("keeps the fault's Reason text and the unparsable body out of the error", () => {
    const quoting = JSON.stringify({
      Body: {
        Fault: {
          Reason: { Text: 'no such folder: Secret-Project' },
          Detail: { Error: { Code: 'mail.NO_SUCH_FOLDER' } },
        },
      },
    });
    const fault = (() => {
      try {
        readSoapAnswer(500, utf8(quoting));
      } catch (e) {
        return e as Error;
      }
    })();
    expect(fault?.message).toBe('Zimbra fault mail.NO_SUCH_FOLDER (HTTP 500)');

    const garbled = (() => {
      try {
        readSoapAnswer(200, utf8('{"Body": private-words-here'));
      } catch (e) {
        return e as Error;
      }
    })();
    expect(garbled).toBeInstanceOf(ZimbraUnreadableAnswer);
    expect(garbled?.message).not.toContain('private-words');
  });
});

describe('soapEnvelope', () => {
  it('carries the session token in the context header only when there is one', () => {
    expect(soapEnvelope({ A: {} })).toEqual({ Body: { A: {} } });
    expect(soapEnvelope({ A: {} }, 't')).toEqual({
      Header: { context: { _jsns: 'urn:zimbra', authToken: { _content: 't' } } },
      Body: { A: {} },
    });
  });
});

describe('ZimbraSoapClient', () => {
  /** A client over streams the test answers; `streams` lists every one it opened. */
  function client(respond: (stream: FakeStream, request: string) => void) {
    const streams: FakeStream[] = [];
    const soap = new ZimbraSoapClient(async () => {
      const stream = new FakeStream();
      stream.onWrite = (request) => respond(stream, request);
      streams.push(stream);
      return stream;
    });
    return { soap, streams };
  }

  it('posts the JSON envelope to /service/soap on the mailbox host', async () => {
    const { soap, streams } = client((s) => s.push(answer(200, '{"Body":{"R":{}}}')));
    await soap.call({ GetInfoRequest: { _jsns: 'urn:zimbraAccount' } });
    const request = streams[0].written[0];
    expect(request.startsWith('POST /service/soap HTTP/1.1\r\n')).toBe(true);
    expect(request).toContain(`\r\nHost: ${MAIL_HOST}\r\n`);
    expect(request.endsWith('{"Body":{"GetInfoRequest":{"_jsns":"urn:zimbraAccount"}}}')).toBe(
      true
    );
  });

  it('serves concurrent calls on ONE connection', async () => {
    const { soap, streams } = client((s) => s.push(answer(200, '{"Body":{"R":{}}}')));
    await Promise.all([soap.call({ A: {} }), soap.call({ B: {} }), soap.call({ C: {} })]);
    expect(streams).toHaveLength(1);
    expect(streams[0].written).toHaveLength(3);
  });

  it('rejects a fault typed, and keeps the connection', async () => {
    const { soap, streams } = client((s) => s.push(answer(500, AUTH_REQUIRED)));
    await expect(soap.call({ GetInfoRequest: {} })).rejects.toMatchObject({
      name: 'ZimbraFault',
      code: 'service.AUTH_REQUIRED',
    });
    await expect(soap.call({ GetInfoRequest: {} })).rejects.toBeInstanceOf(ZimbraFault);
    expect(streams).toHaveLength(1);
  });

  it('opens a new connection when the server ended the last one, and never re-sends', async () => {
    let n = 0;
    const { soap, streams } = client((s) => {
      n++;
      if (n === 2) {
        // The server dies mid-call: that call fails, and is not sent again.
        s.finish();
        return;
      }
      s.push(answer(200, '{"Body":{"R":{}}}'));
    });
    await soap.call({ A: {} });
    await expect(soap.call({ B: {} })).rejects.toMatchObject({ kind: 'ended' });
    await soap.call({ C: {} });
    expect(streams).toHaveLength(2);
    expect(streams[0].written).toHaveLength(2);
    expect(streams[1].written).toHaveLength(1);
  });

  it('re-sends a call that was NEVER SENT exactly once, on a fresh connection', async () => {
    const { soap, streams } = client((s) => {
      // The first connection answers its first call and says it closes: B, queued behind it,
      // never left, and goes out on the next connection.
      const close = streams.indexOf(s) === 0 ? 'Connection: close\r\n' : '';
      const json = '{"Body":{"R":{}}}';
      s.push(`HTTP/1.1 200 X\r\n${close}Content-Length: ${utf8(json).length}\r\n\r\n${json}`);
    });
    const [a, b] = await Promise.all([soap.call({ A: {} }), soap.call({ B: {} })]);
    expect(a).toEqual({ R: {} });
    expect(b).toEqual({ R: {} });
    expect(streams).toHaveLength(2);
    expect(streams[0].written).toHaveLength(1);
    expect(streams[1].written).toHaveLength(1);
    expect(streams[1].written[0]).toContain('"B":{}');
  });

  it('re-sends a plain exchange (upload, download) that was NEVER SENT exactly once too', async () => {
    const { soap, streams } = client((s) => {
      const close = streams.indexOf(s) === 0 ? 'Connection: close\r\n' : '';
      s.push(`HTTP/1.1 200 X\r\n${close}Content-Length: 2\r\n\r\nok`);
    });
    const get = (path: string) => soap.exchange({ method: 'GET', path, headers: {} });
    const [first, second] = await Promise.all([get('/a'), get('/service/home/~/?id=1')]);
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(streams).toHaveLength(2);
    expect(streams[1].written[0].startsWith('GET /service/home/~/?id=1 HTTP/1.1')).toBe(true);
  });

  describe('a cancelled exchange (an upload the reader cancelled)', () => {
    const upload: HttpRequest = {
      method: 'POST',
      path: '/service/upload',
      headers: {},
      body: new Uint8Array(8),
    };

    it('releases the caller at once, cuts the connection it rode alone, and the next call opens a new one', async () => {
      // The upload is never answered: only the cut ends it, as on the wire.
      const { soap, streams } = client((s, request) => {
        if (!request.startsWith('POST /service/upload')) s.push(answer(200, '{"Body":{"R":{}}}'));
      });
      const abort = new AbortController();
      const sent = soap.exchange(upload, abort.signal);
      const settled = expect(sent).rejects.toMatchObject({ kind: 'closed_by_us' });
      await vi.waitFor(() => expect(streams[0]?.written).toHaveLength(1));
      abort.abort();
      await settled;
      expect(streams[0].closeOrdered).toBe(true);
      await expect(soap.call({ A: {} })).resolves.toEqual({ R: {} });
      expect(streams).toHaveLength(2);
    });

    it('is refused before any byte when already cancelled', async () => {
      const { soap, streams } = client((s) => s.push(answer(200, '{"Body":{"R":{}}}')));
      const abort = new AbortController();
      abort.abort();
      await expect(soap.exchange(upload, abort.signal)).rejects.toMatchObject({
        kind: 'closed_by_us',
      });
      expect(streams.every((s) => s.written.length === 0)).toBe(true);
    });

    it('never cuts a connection another call is using: the caller is released, the call lives', async () => {
      let release!: () => void;
      const { soap, streams } = client((s, request) => {
        if (request.includes('"Slow"')) release = () => s.push(answer(200, '{"Body":{"R":{}}}'));
      });
      const slow = soap.call({ Slow: {} });
      await vi.waitFor(() => expect(streams[0]?.written).toHaveLength(1));
      const abort = new AbortController();
      const sent = soap.exchange(upload, abort.signal);
      const settled = expect(sent).rejects.toMatchObject({ kind: 'closed_by_us' });
      abort.abort();
      await settled;
      expect(streams[0].closeOrdered).toBe(false);
      release();
      await expect(slow).resolves.toEqual({ R: {} });
    });
  });

  it('holds the next open after a relay cap refusal, without opening, then opens once it passes', async () => {
    let now = 0;
    let refuse = true;
    let opens = 0;
    const soap = new ZimbraSoapClient(
      async () => {
        opens++;
        if (refuse) throw new MailTransportError('refused', 'closed 4006', 'cap');
        const stream = new FakeStream();
        stream.onWrite = () => stream.push(answer(200, '{"Body":{"R":{}}}'));
        return stream;
      },
      new RelayRefusalGate(() => now)
    );
    await expect(soap.call({ A: {} })).rejects.toMatchObject({ kind: 'refused', refusal: 'cap' });
    await expect(soap.call({ A: {} })).rejects.toMatchObject({ kind: 'refused', refusal: 'cap' });
    expect(opens).toBe(1);
    refuse = false;
    now = CAP_FIRST_MS;
    await expect(soap.call({ A: {} })).resolves.toEqual({ R: {} });
    expect(opens).toBe(2);
  });

  it('never reopens after a not-eligible refusal', async () => {
    let now = 0;
    let opens = 0;
    const soap = new ZimbraSoapClient(
      async () => {
        opens++;
        throw new MailTransportError('refused', 'closed 4005', 'not_eligible');
      },
      new RelayRefusalGate(() => now)
    );
    await expect(soap.call({ A: {} })).rejects.toMatchObject({ refusal: 'not_eligible' });
    now = 1e12;
    await expect(soap.call({ A: {} })).rejects.toMatchObject({ refusal: 'not_eligible' });
    expect(opens).toBe(1);
  });

  it('close ends the stream', async () => {
    const { soap, streams } = client((s) => s.push(answer(200, '{"Body":{"R":{}}}')));
    await soap.call({ A: {} });
    soap.close();
    expect(streams[0].ended).toBe(true);
  });

  describe('a connection whose liveness was not followed is never handed a new call', () => {
    // 1.8.4-alpha.7, bench Mi 9T: the app came back after 80 min off screen, the next call went out
    // on the idle connection it left, the path was dead and the call failed `ended` ~2 min later,
    // shown as "the mail server does not answer".
    it('an idle connection retired when the app left the screen is closed, and the next call opens a new one', async () => {
      const { soap, streams } = client((s) => s.push(answer(200, '{"Body":{"R":{}}}')));
      await soap.call({ A: {} });
      soap.retire('the app left the screen');
      expect(streams[0].ended).toBe(true);
      await soap.call({ B: {} });
      expect(streams).toHaveLength(2);
      expect(streams[1].written).toHaveLength(1);
    });

    it('a call in flight when the app left the screen finishes on its connection, which closes after it', async () => {
      const { soap, streams } = client(() => undefined);
      const inFlight = soap.call({ A: {} });
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 0));
      expect(streams[0].written).toHaveLength(1);
      soap.retire('the app left the screen');
      expect(streams[0].ended).toBe(false);
      streams[0].push(answer(200, '{"Body":{"R":{}}}'));
      await expect(inFlight).resolves.toEqual({ R: {} });
      await new Promise((r) => setTimeout(r, 0));
      expect(streams[0].ended).toBe(true);
      // The next call is not queued behind it: a new connection.
      const next = soap.call({ B: {} });
      await new Promise((r) => setTimeout(r, 0));
      streams[1].push(answer(200, '{"Body":{"R":{}}}'));
      await next;
      expect(streams).toHaveLength(2);
      expect(streams[0].written).toHaveLength(1);
    });

    it('a connection whose open was in flight when the app left serves its call, then is retired', async () => {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      const streams: FakeStream[] = [];
      const soap = new ZimbraSoapClient(async () => {
        await gate;
        const stream = new FakeStream();
        stream.onWrite = () => stream.push(answer(200, '{"Body":{"R":{}}}'));
        streams.push(stream);
        return stream;
      });
      const first = soap.call({ A: {} });
      soap.retire('the app left the screen');
      release();
      await first;
      await soap.call({ B: {} });
      expect(streams).toHaveLength(2);
      expect(streams[0].ended).toBe(true);
    });

    it('a connection opened OFF screen is not reused after the return (every edge retires)', async () => {
      // An iOS background refresh, a watcher's delta or a renewal opens one while the app is away.
      const { soap, streams } = client((s) => s.push(answer(200, '{"Body":{"R":{}}}')));
      await soap.call({ A: {} });
      soap.retire('the app left the screen');
      await soap.call({ OffScreen: {} });
      expect(streams).toHaveLength(2);
      soap.retire('the app came back on screen');
      expect(streams[1].ended).toBe(true);
      await soap.call({ B: {} });
      expect(streams).toHaveLength(3);
      expect(streams[2].written).toHaveLength(1);
    });

    it('an open begun before an edge is not joined by a call after it', async () => {
      const gates: Array<() => void> = [];
      const streams: FakeStream[] = [];
      const soap = new ZimbraSoapClient(async () => {
        await new Promise<void>((r) => gates.push(r));
        const stream = new FakeStream();
        stream.onWrite = () => stream.push(answer(200, '{"Body":{"R":{}}}'));
        streams.push(stream);
        return stream;
      });
      const before = soap.call({ A: {} });
      soap.retire('the app came back on screen');
      const after = soap.call({ B: {} });
      expect(gates).toHaveLength(2);
      gates[0]();
      await before;
      gates[1]();
      await after;
      expect(streams.map((s) => s.written.length)).toEqual([1, 1]);
      await new Promise((r) => setTimeout(r, 0));
      expect(streams[0].ended).toBe(true);
      expect(streams[1].ended).toBe(false);
    });

    it('close fails and closes a call left in flight across a leave', async () => {
      const { soap, streams } = client(() => undefined);
      const inFlight = soap.call({ A: {} });
      await new Promise((r) => setTimeout(r, 0));
      soap.retire('the app left the screen');
      expect(streams[0].ended).toBe(false);
      soap.close();
      expect(streams[0].ended).toBe(true);
      await expect(inFlight).rejects.toMatchObject({ kind: 'closed_by_us' });
    });

    it('a restart never cuts a call in flight on the current connection (a SendMsg), and the retry goes out on a new one', async () => {
      const { soap, streams } = client((s, request) => {
        if (request.includes('SendMsgRequest')) return; // held: the server has not answered yet
        s.push(answer(200, '{"Body":{"R":{}}}'));
      });
      const send = soap.call({ SendMsgRequest: {} });
      await new Promise((r) => setTimeout(r, 0));
      soap.restart('a retry after a failure');
      expect(streams[0].ended).toBe(false);
      await expect(soap.call({ GetFolderRequest: {} })).resolves.toEqual({ R: {} });
      expect(streams).toHaveLength(2);
      streams[0].push(answer(200, '{"Body":{"SendMsgResponse":{}}}'));
      await expect(send).resolves.toEqual({ SendMsgResponse: {} });
      await new Promise((r) => setTimeout(r, 0));
      expect(streams[0].ended).toBe(true);
    });

    it('a restart closes what drained from before a screen edge, and aborts an open in flight', async () => {
      const signals: AbortSignal[] = [];
      const streams: FakeStream[] = [];
      let hang = false;
      const soap = new ZimbraSoapClient((signal) => {
        signals.push(signal!);
        if (hang) return new Promise(() => undefined);
        const stream = new FakeStream();
        streams.push(stream);
        return Promise.resolve(stream);
      });
      const acrossLeave = soap.call({ A: {} });
      await new Promise((r) => setTimeout(r, 0));
      soap.retire('the app left the screen');
      soap.retire('the app came back on screen');
      hang = true;
      void soap.call({ B: {} });
      soap.restart('a retry after a failure');
      expect(streams[0].ended).toBe(true);
      await expect(acrossLeave).rejects.toMatchObject({ kind: 'closed_by_us' });
      expect(signals[1].aborted).toBe(true);
    });

    it('a second retry never cuts the SendMsg the first one spared', async () => {
      const { soap, streams } = client((s, request) => {
        if (request.includes('SendMsgRequest')) return; // held: the server has not answered yet
        s.push(answer(200, '{"Body":{"R":{}}}'));
      });
      const send = soap.call({ SendMsgRequest: {} });
      await new Promise((r) => setTimeout(r, 0));
      soap.restart('a retry after a failure');
      await soap.call({ GetFolderRequest: {} });
      soap.restart('a retry after a failure');
      expect(streams[0].ended).toBe(false);
      await expect(soap.call({ GetFolderRequest: {} })).resolves.toEqual({ R: {} });
      streams[0].push(answer(200, '{"Body":{"SendMsgResponse":{}}}'));
      await expect(send).resolves.toEqual({ SendMsgResponse: {} });
      await new Promise((r) => setTimeout(r, 0));
      expect(streams[0].ended).toBe(true);
    });

    it('a call a retry spared that then crosses a screen edge is closed by the next retry', async () => {
      const { soap, streams } = client((s, request) => {
        if (request.includes('SendMsgRequest')) return;
        s.push(answer(200, '{"Body":{"R":{}}}'));
      });
      const send = soap.call({ SendMsgRequest: {} });
      await new Promise((r) => setTimeout(r, 0));
      soap.restart('a retry after a failure');
      soap.retire('the app left the screen');
      soap.restart('a retry after a failure');
      expect(streams[0].ended).toBe(true);
      await expect(send).rejects.toMatchObject({ kind: 'closed_by_us' });
    });

    it('a call that waited on an open a retry aborted is sent once on a new connection, never failed', async () => {
      // A compose's SendMsg waiting for a connection when an unrelated "Réessayer" is pressed:
      // none of its bytes left, so it goes out on the retry's connection instead of failing.
      const signals: AbortSignal[] = [];
      const streams: FakeStream[] = [];
      const soap = new ZimbraSoapClient((signal) => {
        signals.push(signal!);
        if (signals.length === 1) {
          return new Promise((_, reject) =>
            signal!.addEventListener('abort', () =>
              reject(new MailTransportError('closed', 'aborted'))
            )
          );
        }
        const stream = new FakeStream();
        stream.onWrite = () => stream.push(answer(200, '{"Body":{"R":{}}}'));
        streams.push(stream);
        return Promise.resolve(stream);
      });
      const send = soap.call({ SendMsgRequest: {} });
      soap.restart('a retry after a failure');
      const retry = soap.call({ GetFolderRequest: {} });
      await expect(send).resolves.toEqual({ R: {} });
      await expect(retry).resolves.toEqual({ R: {} });
      expect(signals[0].aborted).toBe(true);
      expect(signals).toHaveLength(2);
      expect(streams).toHaveLength(1);
      expect(streams[0].written).toHaveLength(2);
    });

    it('a close still fails a call waiting on an open: nothing is re-sent on a closed client', async () => {
      const soap = new ZimbraSoapClient(
        (signal) =>
          new Promise((_, reject) =>
            signal!.addEventListener('abort', () =>
              reject(new MailTransportError('closed', 'aborted'))
            )
          )
      );
      const waiting = soap.call({ A: {} });
      soap.close();
      await expect(waiting).rejects.toMatchObject({ kind: 'closed' });
    });

    it('close fails a call whose answer never came, so a retry opens a fresh connection instead of queueing behind it', async () => {
      // The same reading: a retry's connection opened, its answer never came, and every later
      // "Réessayer" joined it - only a cold start recovered.
      const { soap, streams } = client(() => undefined);
      const stuck = soap.call({ A: {} });
      await new Promise((r) => setTimeout(r, 0));
      soap.close();
      await expect(stuck).rejects.toMatchObject({ kind: 'closed_by_us' });
      const retry = soap.call({ A: {} });
      await new Promise((r) => setTimeout(r, 0));
      streams[1].push(answer(200, '{"Body":{"R":{}}}'));
      await expect(retry).resolves.toEqual({ R: {} });
    });

    it('close aborts an open that never completes (a handshake that hangs), and the retry opens a fresh one', async () => {
      const signals: (AbortSignal | undefined)[] = [];
      const soap = new ZimbraSoapClient((signal) => {
        signals.push(signal);
        if (signals.length === 1) return new Promise(() => undefined);
        const stream = new FakeStream();
        stream.onWrite = () => stream.push(answer(200, '{"Body":{"R":{}}}'));
        return Promise.resolve(stream);
      });
      void soap.call({ A: {} });
      soap.close();
      // The hung open is told to give its socket back; the retry does not join it.
      expect(signals[0]?.aborted).toBe(true);
      await expect(soap.call({ A: {} })).resolves.toEqual({ R: {} });
      expect(signals).toHaveLength(2);
      expect(signals[1]?.aborted).toBe(false);
    });
  });
});
