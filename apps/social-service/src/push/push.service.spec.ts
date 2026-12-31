import { Logger } from '@nestjs/common';
import { describePushFailure, PUSH_CONTENT_DEFAULT_TYPE, PushService } from './push.service';

const ORIGINAL_SECRET = process.env.INTERNAL_SECRET;

/** Puts INTERNAL_SECRET back as the run found it, so no spec leaks it to the next. */
function restoreSecret(): void {
  if (ORIGINAL_SECRET === undefined) delete process.env.INTERNAL_SECRET;
  else process.env.INTERNAL_SECRET = ORIGINAL_SECRET;
}

describe('PushService failure line', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    restoreSecret();
  });

  it('names a timeout and the budget it ran out of, inside one line', () => {
    const timeout = new DOMException('The operation timed out.', 'TimeoutError');
    const line = describePushFailure(timeout);
    expect(line).toContain('TimeoutError: The operation timed out.');
    expect(line).toContain('chat-delivery did not answer within');
  });

  it('carries any other error as name and message, and a non-error as text', () => {
    expect(describePushFailure(new TypeError('fetch failed'))).toBe('TypeError: fetch failed');
    expect(describePushFailure('boom')).toBe('boom');
  });

  it('logs ONE warn whose message holds the error, never a second context line', async () => {
    process.env.INTERNAL_SECRET = 'secret';
    const service = new PushService();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('fetch failed'));

    await service.notify('user-1', 't', 'b');

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '[PUSH] notify failed for user=user-1: TypeError: fetch failed'
    );
  });

  it('returns what chat-delivery did, and null for anything that is not an answer', async () => {
    process.env.INTERNAL_SECRET = 'secret';
    const service = new PushService();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const fetchSpy = jest.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(Response.json({ sent: 2, failed: 1 }));
    await expect(service.notify('u', 't', 'b')).resolves.toEqual({ sent: 2, failed: 1 });
    fetchSpy.mockResolvedValueOnce(new Response('no', { status: 500 }));
    await expect(service.notify('u', 't', 'b')).resolves.toBeNull();
    fetchSpy.mockResolvedValueOnce(Response.json({ other: 1 }));
    await expect(service.notify('u', 't', 'b')).resolves.toBeNull();
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    await expect(service.notify('u', 't', 'b')).resolves.toBeNull();
  });
});

describe('PushService.notifyContentOutcome kind', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    restoreSecret();
  });

  /** The data map chat-delivery receives for one content push. */
  async function sentData(data: Record<string, string>): Promise<Record<string, string>> {
    process.env.INTERNAL_SECRET = 'secret';
    const service = new PushService();
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(Response.json({ sent: 1, failed: 0 }));
    await service.notifyContentOutcome(
      'u',
      { key: 'social_quiet_activity', actorName: '', arg: '' },
      data
    );
    return JSON.parse(String((fetchSpy.mock.calls[0][1] as RequestInit).body)).data;
  }

  it('gives a push whose caller named no type the kind the device routes by', async () => {
    // The referent activity and the MiGallery notice named none: their envelope was refused on the
    // phone as `push-without-type`.
    const data = await sentData({ target: 'activity' });
    expect(data.type).toBe(PUSH_CONTENT_DEFAULT_TYPE);
    expect(data.type).toBe('social');
  });

  it("keeps a caller's own type", async () => {
    const data = await sentData({ type: 'form_reminder', formId: 'f1' });
    expect(data.type).toBe('form_reminder');
  });
});
