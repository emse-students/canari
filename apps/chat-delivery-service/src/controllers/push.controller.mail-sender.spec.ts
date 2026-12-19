/// <reference types="jest" />

import { BadRequestException, HttpException, Logger } from '@nestjs/common';
import { PushController } from './push.controller';

/**
 * `POST /mls/push/mail-sender`: the phone's background notice asks who sent a new mail. The address is in
 * the BODY, the decision is core's (the screen's own lookup), and nothing of the mail reaches a line.
 */
describe('PushController - POST mls/push/mail-sender', () => {
  const ADDRESS = 'jane.doe@etu.emse.fr';
  const MEMBER = '0123456789abcdef-member-id';
  let controller: PushController;
  let lines: string[];
  let fetchSpy: jest.SpyInstance;
  let saved: string | undefined;
  const res = () => ({ set: jest.fn() }) as never;

  beforeEach(() => {
    saved = process.env.INTERNAL_SECRET;
    process.env.INTERNAL_SECRET = 'the-internal-secret';
    lines = [];
    for (const level of ['log', 'warn', 'debug'] as const) {
      jest
        .spyOn(Logger.prototype, level)
        .mockImplementation((...args: unknown[]) => void lines.push(String(args[0])));
    }
    controller = new PushController(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never
    );
    fetchSpy = jest.spyOn(globalThis, 'fetch');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    if (saved === undefined) delete process.env.INTERNAL_SECRET;
    else process.env.INTERNAL_SECRET = saved;
  });

  const ask = (address: unknown = ADDRESS) =>
    controller.mailSenderForPush({ userId: 'u-1', deviceId: 'dev-1', address }, res());

  it('forwards the address in a BODY with the service credential and the proven account, and answers the member', async () => {
    fetchSpy.mockResolvedValue(new Response(JSON.stringify({ userId: MEMBER }), { status: 200 }));
    await expect(ask()).resolves.toEqual({ userId: MEMBER });
    const [url, init] = fetchSpy.mock.calls[0];
    expect(String(url)).toMatch(/\/api\/users\/internal\/mail-sender$/);
    expect(String(url)).not.toContain('jane');
    expect((init as RequestInit).headers).toMatchObject({
      'x-internal-secret': 'the-internal-secret',
    });
    expect(JSON.parse(String((init as RequestInit).body))).toEqual({
      requesterId: 'u-1',
      address: ADDRESS,
    });
  });

  it('no member, and cannot tell, are answers - not errors', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({ userId: null }), { status: 200 }));
    await expect(ask()).resolves.toEqual({ userId: null });
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ userId: null, unknown: true }), { status: 200 })
    );
    await expect(ask()).resolves.toEqual({ userId: null, unknown: true });
  });

  it("forwards core's refusal as its status (429 is the daily cap) and says an unreachable core as 503", async () => {
    fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 429 }));
    await expect(ask()).rejects.toMatchObject({ status: 429 });
    fetchSpy.mockRejectedValueOnce(new Error('connect refused to the host'));
    const refusal = await ask().catch((e: unknown) => e);
    expect(refusal).toBeInstanceOf(HttpException);
    expect((refusal as HttpException).getStatus()).toBe(503);
  });

  it('a body without an address is a 400 and nothing is asked', async () => {
    await expect(ask(null)).rejects.toBeInstanceOf(BadRequestException);
    await expect(ask('')).rejects.toBeInstanceOf(BadRequestException);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('NO LINE NAMES THE ADDRESS OR THE FULL MEMBER ID, whatever the outcome', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ userId: MEMBER }), { status: 200 })
    );
    await ask();
    fetchSpy.mockResolvedValueOnce(new Response('{}', { status: 403 }));
    await ask().catch(() => undefined);
    fetchSpy.mockRejectedValueOnce(new Error(`failed for ${ADDRESS}`));
    await ask().catch(() => undefined);
    const all = lines.join('\n');
    expect(all).toContain('[PUSH_MAIL_SENDER] outcome=member status=200');
    expect(all).not.toMatch(/jane|@etu|member-id/);
  });
});
