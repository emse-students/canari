import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('$lib/utils/apiJson', () => ({
  readApiJson: vi.fn(async (res: Response) => JSON.parse(await res.text())),
}));

import {
  postMailCheck,
  MailCheckSubscription,
  type MailCheckAnswer,
  type MailCheckTarget,
} from './mailCheckSubscription';

/**
 * THE iPHONE'S MAIL-CHECK SUBSCRIPTION FOLLOWS THE DEVICE'S WANT (owner, 2026-11-29): every event that
 * changes the want or the registration row re-sends it until the server holds it, a repeat sends
 * nothing, and a sign-out forgets it - never a timer.
 */
describe('MailCheckSubscription', () => {
  const auth = { tokenNow: async () => 't', renew: async () => 't' };
  const target: MailCheckTarget = { apiBaseUrl: 'https://api', deviceId: 'phone', auth };

  function subject(answers: MailCheckAnswer[] = []) {
    const sent: boolean[] = [];
    const send = vi.fn(async (_t: MailCheckTarget, want: boolean) => {
      sent.push(want);
      return answers.shift() ?? 'stored';
    });
    return { sub: new MailCheckSubscription(send, () => undefined), send, sent };
  }

  it('a want before any registration is sent once the device registers', async () => {
    const { sub, sent } = subject();
    await sub.want(true);
    expect(sent).toEqual([]);
    await sub.registered(target, true);
    expect(sent).toEqual([true]);
  });

  it('the same want twice, and a registration that wrote nothing, send nothing more', async () => {
    const { sub, sent } = subject();
    await sub.registered(target, true);
    await sub.want(true);
    await sub.want(true);
    await sub.registered(target, false);
    expect(sent).toEqual([true]);
    await sub.want(false);
    expect(sent).toEqual([true, false]);
  });

  it('a registration that WROTE a row states the want again (a new row starts unsubscribed)', async () => {
    const { sub, sent } = subject();
    await sub.registered(target, true);
    await sub.want(true);
    await sub.registered(target, true);
    expect(sent).toEqual([true, true]);
  });

  it('no iOS registration yet, then a failure: each is stated again at the next registration', async () => {
    const { sub, sent } = subject(['not_registered', 'failed', 'stored']);
    await sub.registered(target, false);
    await sub.want(true);
    await sub.registered(target, false);
    await sub.registered(target, false);
    await sub.registered(target, false);
    expect(sent).toEqual([true, true, true]);
  });

  it('a registration that answers what its row holds is believed: a kept subscription states nothing', async () => {
    const { sub, sent } = subject();
    await sub.want(true);
    // A cold launch woken by the mail-check push: its registration kept the subscribed row.
    await sub.registered(target, true, true);
    expect(sent).toEqual([]);
    // A NEW row (unsubscribed) is answered false: the want is stated.
    await sub.registered(target, true, false);
    expect(sent).toEqual([true]);
    // An answer that does not say (an older server): unknown, so the want is stated again.
    await sub.registered(target, true, null);
    expect(sent).toEqual([true, true]);
  });

  it('a change while a request runs is sent after it, one request at a time', async () => {
    const { sub, send, sent } = subject();
    await sub.registered(target, true);
    let release: () => void = () => undefined;
    send.mockImplementationOnce(async (_t, want) => {
      sent.push(want);
      await new Promise<void>((r) => (release = r));
      return 'stored';
    });
    const first = sub.want(true);
    const second = sub.want(false);
    expect(sent).toEqual([true]);
    release();
    await Promise.all([first, second]);
    expect(sent).toEqual([true, false]);
  });

  it('a sign-out forgets the want: the next session states its own', async () => {
    const { sub, sent } = subject();
    await sub.registered(target, true);
    await sub.want(true);
    sub.ended();
    await sub.registered(target, true);
    expect(sent).toEqual([true]);
    await sub.want(false);
    expect(sent).toEqual([true, false]);
  });

  it('an answer about a registration replaced meanwhile is not taken as acknowledged', async () => {
    const { sub, send, sent } = subject();
    await sub.registered(target, true);
    let release: () => void = () => undefined;
    send.mockImplementationOnce(async (_t, want) => {
      sent.push(want);
      await new Promise<void>((r) => (release = r));
      return 'stored';
    });
    const pending = sub.want(true);
    sub.ended();
    release();
    await pending;
    await sub.want(true);
    await sub.registered(target, false);
    // Stated again for the new session's registration: the old answer acknowledged nothing.
    expect(sent).toEqual([true, true]);
  });
});

describe('postMailCheck', () => {
  const auth = { tokenNow: async () => 'bearer', renew: async () => 'bearer2' };
  const target: MailCheckTarget = { apiBaseUrl: 'https://api', deviceId: 'phone', auth };
  afterEach(() => vi.unstubAllGlobals());

  const answering = (status: number, body = '{}') => {
    const fetchMock = vi.fn(async () => new Response(body, { status }));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  };

  it('states the boolean and the device, nothing else, with the session bearer', async () => {
    const fetchMock = answering(200, '{"subscribed":true}');
    expect(await postMailCheck(target, true)).toBe('stored');
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api/api/mls/push/mail-check');
    expect(JSON.parse(String(init.body))).toEqual({ deviceId: 'phone', subscribed: true });
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer bearer');
  });

  it('the TYPED 404 is "no iOS registration yet"; any other refusal or a throw is "failed", never thrown', async () => {
    answering(404, '{"code":"MAIL_CHECK_NOT_REGISTERED","message":"no row"}');
    expect(await postMailCheck(target, true)).toBe('not_registered');
    // A 404 without that code (an edge, a route a deploy has not reached) is not that answer.
    answering(404, '{"code":"SOMETHING_ELSE"}');
    expect(await postMailCheck(target, true)).toBe('failed');
    answering(404, '<html>not found</html>');
    expect(await postMailCheck(target, true)).toBe('failed');
    answering(500);
    expect(await postMailCheck(target, true)).toBe('failed');
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('offline')))
    );
    expect(await postMailCheck(target, false)).toBe('failed');
  });
});
