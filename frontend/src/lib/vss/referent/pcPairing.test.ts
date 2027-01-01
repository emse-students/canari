import { VssError } from '../engine';
import { MAX_ATTEMPTS, PAIRING_POLL_MS, runPcPairing, type PcPairingDeps } from './pcPairing';
import type { MailboxRead } from './pairingMailbox';

interface Rig {
  deps: PcPairingDeps;
  calls: string[];
  secrets: Uint8Array[];
  reads: (MailboxRead | Error)[];
  claims: ('claimed' | 'replaced-expired' | 'taken')[];
  chooses: (Error | { length: number; hash: string })[];
  sleeps: number[];
  controller: AbortController;
}

function rig(): Rig {
  const r: Rig = {
    calls: [],
    secrets: [],
    reads: [],
    claims: [],
    chooses: [],
    sleeps: [],
    controller: new AbortController(),
    deps: undefined as never,
  };
  let n = 0;
  r.deps = {
    newSecret: async () => {
      const s = new Uint8Array(16).fill(++n);
      r.secrets.push(s);
      r.calls.push('secret');
      return s;
    },
    address: async (s) => `addr${s[0]}`,
    qr: async (s) => `qr${s[0]}`,
    claim: async (a) => {
      r.calls.push(`claim ${a}`);
      return r.claims.shift() ?? 'claimed';
    },
    read: async () => {
      r.calls.push('read');
      const next = r.reads.shift();
      if (!next) {
        r.controller.abort();
        throw new Error('script ended');
      }
      if (next instanceof Error) throw next;
      return next;
    },
    ack: async (a) => {
      r.calls.push(`ack ${a}`);
    },
    entries: async () => ['e'],
    choose: async () => {
      r.calls.push('choose');
      const next = r.chooses.shift();
      if (!next) throw new VssError('refused');
      if (next instanceof Error) throw next;
      return next;
    },
    sleep: async (ms) => {
      r.sleeps.push(ms);
    },
    show: (qr) => r.calls.push(`show ${qr}`),
    keep: async (a) => {
      r.calls.push(`keep ${a.length}`);
    },
  };
  return r;
}

const live = (...m: number[]): MailboxRead => ({
  state: 'live',
  messages: m.map((x) => new Uint8Array([x])),
});

describe('the PC pairing', () => {
  it('claims before it shows the QR, polls at the design cadence, anchors and acknowledges', async () => {
    const r = rig();
    r.reads.push(live(), live(1));
    r.chooses.push({ length: 3, hash: 'aa' });
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out).toEqual({ kind: 'anchored', anchor: { length: 3, hash: 'aa' } });
    expect(r.calls).toEqual([
      'secret',
      'claim addr1',
      'show qr1',
      'read',
      'read',
      'choose',
      'keep 3',
      'ack addr1',
    ]);
    expect(r.sleeps).toEqual([PAIRING_POLL_MS]);
    expect(PAIRING_POLL_MS).toBe(3000);
    // `s` is wiped once the pairing is over
    expect([...r.secrets[0]]).toEqual(Array.from({ length: 16 }, () => 0));
  });

  it('never shows a QR for an address it does not own, and draws a new secret each time', async () => {
    const r = rig();
    r.claims.push('taken', 'replaced-expired', 'taken');
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out).toEqual({ kind: 'discarded', why: 'taken' });
    expect(r.calls.filter((c) => c.startsWith('show'))).toEqual([]);
    expect(r.secrets).toHaveLength(MAX_ATTEMPTS);
    // a dead secret is never claimed again
    const claimed = r.calls.filter((c) => c.startsWith('claim'));
    expect(new Set(claimed).size).toBe(MAX_ATTEMPTS);
  });

  it("discards s on the server's expired and starts over with a new one", async () => {
    const r = rig();
    r.reads.push({ state: 'expired', messages: [] }, live(1));
    r.chooses.push({ length: 2, hash: 'bb' });
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out.kind).toBe('anchored');
    expect(r.calls.filter((c) => c.startsWith('show'))).toEqual(['show qr1', 'show qr2']);
    expect(r.calls).toContain('ack addr2');
    expect([...r.secrets[0]]).toEqual(Array.from({ length: 16 }, () => 0));
  });

  it('reads a failed fetch as nothing, never as expiry', async () => {
    const r = rig();
    r.reads.push(new TypeError('network'), live(1));
    r.chooses.push({ length: 2, hash: 'cc' });
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out.kind).toBe('anchored');
    expect(r.calls.filter((c) => c === 'secret')).toHaveLength(1);
  });

  it('keeps polling while no message is believed (not-anchored stays), then anchors', async () => {
    const r = rig();
    r.reads.push(live(9), live(9, 1));
    r.chooses.push(new VssError('refused'), { length: 4, hash: 'dd' });
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out).toEqual({ kind: 'anchored', anchor: { length: 4, hash: 'dd' } });
    // nothing is kept or acknowledged until a message is believed, and the anchor is kept BEFORE the ack
    expect(r.calls.slice(r.calls.indexOf('read'))).toEqual([
      'read',
      'choose',
      'read',
      'choose',
      'keep 4',
      'ack addr1',
    ]);
  });

  it('does not acknowledge an anchor it could not keep: the server still holds the only copy', async () => {
    const r = rig();
    r.reads.push(live(1), live(1));
    r.chooses.push({ length: 2, hash: 'ff' }, { length: 2, hash: 'ff' });
    let first = true;
    r.deps.keep = async () => {
      r.calls.push('keep');
      if (first) {
        first = false;
        throw new Error('disk full');
      }
    };
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out.kind).toBe('anchored');
    // the first attempt is never followed by an ack; only the kept one is
    expect(r.calls.slice(r.calls.indexOf('keep'))).toEqual([
      'keep',
      'read',
      'choose',
      'keep',
      'ack addr1',
    ]);
  });

  it("discards s on the server's none after a claim, and starts over", async () => {
    const r = rig();
    r.reads.push({ state: 'none', messages: [] }, live(1));
    r.chooses.push({ length: 2, hash: 'ab' });
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out.kind).toBe('anchored');
    expect(r.calls.filter((c) => c.startsWith('show'))).toEqual(['show qr1', 'show qr2']);
  });

  it('backs off longer on a 429, never at the usual cadence', async () => {
    const r = rig();
    r.reads.push(Object.assign(new Error('throttled'), { status: 429 }), live(1));
    r.chooses.push({ length: 2, hash: 'cd' });
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out.kind).toBe('anchored');
    expect(r.sleeps).toEqual([PAIRING_POLL_MS * 4]);
  });

  it('stays anchored when the acknowledgement fails in transport', async () => {
    const r = rig();
    r.reads.push(live(1));
    r.chooses.push({ length: 2, hash: 'ee' });
    r.deps.ack = async () => {
      throw new TypeError('network');
    };
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out.kind).toBe('anchored');
  });

  it('stops when the route is left and wipes s', async () => {
    const r = rig();
    r.reads.push(live());
    r.deps.sleep = async () => r.controller.abort();
    const out = await runPcPairing(r.deps, r.controller.signal);
    expect(out).toEqual({ kind: 'discarded', why: 'aborted' });
    expect([...r.secrets[0]]).toEqual(Array.from({ length: 16 }, () => 0));
    expect(r.calls).not.toContain('ack addr1');
  });
});
