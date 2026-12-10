import { describe, expect, it } from 'vitest';
import type { MlsHostCallOutcome } from './mlsHostConnection';
import {
  MlsHostCallError,
  MlsHostHoldFailedError,
  MlsHostNotCrossableError,
  createPortMlsHost,
} from './mlsHostPort';
import type { MlsHostOp } from './mlsHostProtocol';

type Refusal = Extract<MlsHostCallOutcome, { ok: false }>['refusal'];

/** A connection whose answers a test scripts per member; it records what was actually sent. */
function setup(
  answers: Record<string, () => MlsHostCallOutcome | Promise<MlsHostCallOutcome>> = {}
) {
  const sent: { member: string; args: unknown[] }[] = [];
  const logs: string[] = [];
  const connection = {
    async call(_op: MlsHostOp, args?: unknown) {
      const { member, args: a } = args as { member: string; args: unknown[] };
      sent.push({ member, args: a });
      return answers[member]?.() ?? { ok: true as const, value: `${member}-ok` };
    },
  };
  const host = createPortMlsHost(connection, (l) => logs.push(l)) as unknown as Record<
    string,
    (...a: unknown[]) => Promise<unknown>
  >;
  return { host, sent, logs };
}

const refused = (refusal: Refusal): MlsHostCallOutcome =>
  ({ ok: false, refusal, detail: 'x' }) as MlsHostCallOutcome;

describe('the port-backed MLS host', () => {
  it('sends an async member as one mls call and returns its value', async () => {
    const { host, sent } = setup();
    expect(await host.exportSecret('g', 1)).toBe('exportSecret-ok');
    expect(sent).toEqual([{ member: 'exportSecret', args: ['g', 1] }]);
  });

  it('rejects a refusal as a MlsHostCallError carrying the cause and the error name', async () => {
    const { host } = setup({
      exportSecret: () =>
        ({ ok: false, refusal: 'failed', detail: 'bad', errorName: 'E' }) as never,
    });
    await expect(host.exportSecret('g')).rejects.toMatchObject({
      name: 'MlsHostCallError',
      member: 'exportSecret',
      refusal: 'failed',
      errorName: 'E',
    });
  });

  it('answers not-crossable, logged, when the call cannot be posted (an argument that does not clone)', async () => {
    const logs: string[] = [];
    const host = createPortMlsHost(
      {
        call: async () => {
          throw Object.assign(new Error('not cloneable'), { name: 'DataCloneError' });
        },
      },
      (l) => logs.push(l)
    ) as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    await expect(host.exportSecret('g', () => 1)).rejects.toMatchObject({
      name: 'MlsHostCallError',
      member: 'exportSecret',
      refusal: 'not-crossable',
      errorName: 'DataCloneError',
    });
    expect(logs.some((l) => l.includes('ERROR') && l.includes('could not be sent'))).toBe(true);
  });

  it('throws not-crossable for a callback member, a sync member and the handler', () => {
    const { host } = setup();
    expect(() => host.runUnderMlsLock()).toThrow(MlsHostNotCrossableError);
    expect(() => host.createDecryptSession()).toThrow(MlsHostNotCrossableError);
    expect(() => (host as unknown as { onChannelEvent: unknown }).onChannelEvent).not.toThrow();
    expect(() => {
      (host as unknown as { onChannelEvent: unknown }).onChannelEvent = () => {};
    }).toThrow(MlsHostNotCrossableError);
  });

  describe('a hold the port rejects is a hold not taken', () => {
    it.each<Refusal>(['worker-gone', 'failed', 'not-open'])(
      'after a hold refused %s, no ratchet-moving member reaches the port',
      async (refusal) => {
        const { host, sent, logs } = setup({ holdForHandOff: () => refused(refusal) });
        await expect(host.holdForHandOff()).rejects.toBeInstanceOf(MlsHostCallError);
        sent.length = 0;
        for (const member of ['sendMessage', 'processIncomingMessage', 'addMember']) {
          await expect(host[member]('g')).rejects.toBeInstanceOf(MlsHostHoldFailedError);
        }
        expect(sent).toEqual([]);
        expect(logs.some((l) => l.includes('ERROR') && l.includes('failing closed'))).toBe(true);
      }
    );

    it('is cleared by a release, a hold that succeeds, and a successful reload', async () => {
      let holdOk = false;
      const { host, sent } = setup({
        holdForHandOff: () => (holdOk ? { ok: true, value: undefined } : refused('failed')),
      });
      await host.holdForHandOff().catch(() => undefined);
      await expect(host.sendMessage('g')).rejects.toBeInstanceOf(MlsHostHoldFailedError);

      host.releaseHandOff('done');
      await host.sendMessage('g');
      expect(sent.at(-1)?.member).toBe('sendMessage');

      await host.holdForHandOff().catch(() => undefined);
      await expect(host.sendMessage('g')).rejects.toBeInstanceOf(MlsHostHoldFailedError);
      holdOk = true;
      await host.holdForHandOff();
      await host.sendMessage('g');

      holdOk = false;
      await host.holdForHandOff().catch(() => undefined);
      await host.reloadStateFromDisk('g');
      await host.sendMessage('g');
      expect(sent.at(-1)?.member).toBe('sendMessage');
    });

    it('lets the members that end the hold through while it is failed', async () => {
      const { host, sent } = setup({ holdForHandOff: () => refused('worker-gone') });
      await host.holdForHandOff().catch(() => undefined);
      sent.length = 0;
      await host.reloadStateFromDisk('g');
      expect(sent.map((s) => s.member)).toEqual(['reloadStateFromDisk']);
    });
  });
});
