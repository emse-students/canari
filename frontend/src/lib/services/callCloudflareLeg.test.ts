import { beforeEach, describe, expect, it, vi } from 'vitest';

const logs: string[] = [];
vi.mock('../utils/sessionLog', () => ({ appendLog: (l: string) => logs.push(l) }));

import {
  CallCloudflareConnectionFailedError,
  CallCloudflareLeg,
  CallCloudflareStepError,
  CallCloudflareTrackUnattributedError,
  type CallCloudflareApi,
  type CallCloudflareLegHooks,
  type CfAnswer,
  type CfRosterEntry,
} from './callCloudflareLeg';

let steps: string[] = [];

class FakeSender {
  transform: unknown = null;
  constructor(public track: { kind: string; id: string } | null) {}
  getParameters() {
    return { encodings: [{}] } as RTCRtpSendParameters;
  }
  async setParameters() {}
}
class FakeTransceiver {
  mid: string | null = null;
  readonly sender: FakeSender;
  readonly receiver = { transform: null as unknown };
  constructor(
    track: { kind: string; id: string } | null,
    public readonly kind: string
  ) {
    this.sender = new FakeSender(track);
  }
}

class FakePc {
  signalingState: RTCSignalingState = 'stable';
  localDescription: { type: RTCSdpType; sdp: string } | null = null;
  connectionState: RTCPeerConnectionState = 'new';
  transceivers: FakeTransceiver[] = [];
  closed = false;
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  /** The mids the next remote OFFER creates transceivers for (Cloudflare's pull offer). */
  offerMids: { mid: string; kind: string; id: string }[] = [];
  private nextMid = 0;
  addTransceiver(track: { kind: string; id: string }) {
    const t = new FakeTransceiver(track, track.kind);
    t.mid = String(this.nextMid++);
    this.transceivers.push(t);
    return t;
  }
  removeTrack(s: FakeSender) {
    s.track = null;
  }
  getSenders() {
    return this.transceivers.map((t) => t.sender);
  }
  async createOffer() {
    return { type: 'offer' as const, sdp: 'client-offer' };
  }
  async createAnswer() {
    return { type: 'answer' as const, sdp: 'client-answer' };
  }
  async setLocalDescription(d: { type: RTCSdpType; sdp?: string }) {
    steps.push(`setLocal ${d.type}`);
    this.localDescription = { type: d.type, sdp: d.sdp ?? '' };
  }
  async setRemoteDescription(d: RTCSessionDescriptionInit) {
    steps.push(`setRemote ${d.type}`);
    if (d.type === 'offer') {
      for (const o of this.offerMids.splice(0)) {
        const t = new FakeTransceiver(null, o.kind);
        t.mid = o.mid;
        this.transceivers.push(t);
        this.ontrack?.({
          track: { kind: o.kind, id: o.id },
          receiver: t.receiver,
          transceiver: t,
          streams: [{ id: 'cf' }],
        });
      }
    }
  }
  close() {
    this.closed = true;
  }
}

const SELF = 'AAAA-self';
const BOB = 'bbbb-bob';
const CAROL = 'cccc-carol';

let pc: FakePc;
let roster: CfRosterEntry[];
let calls: string[];
let pushAnswer: CfAnswer;
let pullAnswer: (names: { sessionId: string; trackName: string }[]) => CfAnswer;
let failures: Error[];
let remote: { peer: string; id: string }[];
let gone: { peer: string; id: string }[];
let joined: number[];
let othersSeen: number[];
let onOthersThrows = false;
let api: CallCloudflareApi;

function hooks(): CallCloudflareLegHooks {
  return {
    createPeerConnection: () => pc as unknown as RTCPeerConnection,
    holdVideoCodec: (_t, kind) => (kind === 'video' ? 'video/VP8' : undefined),
    attachSenderTransform: (s, kind, _c, how) => {
      steps.push(`sender ${kind} ${how}`);
      (s as unknown as FakeSender).transform = { kind };
    },
    attachReceiverTransform: (_r, kind, peer) => steps.push(`receiver ${kind} ${peer}`),
    senderCreated: () => {},
    cameraRefused: () => {},
    onJoined: (n) => joined.push(n as number),
    onOthers: (n) => {
      othersSeen.push(n);
      if (onOthersThrows) throw new Error('owner broke');
    },
    onRemoteTrack: (peer, track) => remote.push({ peer, id: track.id }),
    onRemoteTrackGone: (peer, track) => gone.push({ peer, id: track.id }),
    onConnectionState: () => {},
    onFailed: (e) => failures.push(e),
  };
}

function makeLeg(tracks = [{ kind: 'audio', id: 'mic' }]) {
  return new CallCloudflareLeg(
    SELF,
    {
      stream: {} as MediaStream,
      tracks: tracks as unknown as MediaStreamTrack[],
    },
    api,
    hooks()
  );
}

beforeEach(() => {
  logs.length = 0;
  steps = [];
  pc = new FakePc();
  roster = [];
  calls = [];
  failures = [];
  remote = [];
  gone = [];
  joined = [];
  othersSeen = [];
  onOthersThrows = false;
  pushAnswer = { sessionDescription: { type: 'answer', sdp: 'cf-answer' }, tracks: [] };
  pullAnswer = (names) => ({
    sessionDescription: { type: 'offer', sdp: 'cf-offer' },
    tracks: names.map((n, i) => ({ mid: `p${i}`, trackName: n.trackName })),
  });
  api = {
    openSession: async () => {
      calls.push('session');
      return { sessionId: 'sess-self', others: roster.length };
    },
    pushTracks: async (_s, _o, tracks) => {
      calls.push(`push ${tracks.map((t) => t.trackName).join(',')}`);
      return pushAnswer;
    },
    pullTracks: async (_s, tracks) => {
      calls.push(`pull ${tracks.map((t) => `${t.sessionId}/${t.trackName}`).join(',')}`);
      return pullAnswer(tracks);
    },
    renegotiate: async () => {
      calls.push('renegotiate');
      return {};
    },
    roster: async () => ({ participants: roster, others: roster.length }),
    leave: async () => {
      calls.push('leave');
      return { others: 0 };
    },
  };
});

describe('CallCloudflareLeg', () => {
  it('attaches the encrypt transform in the task that creates the sender, before any request', () => {
    const leg = makeLeg([
      { kind: 'audio', id: 'mic' },
      { kind: 'video', id: 'cam' },
    ]);
    leg.open();
    expect(steps).toEqual(['sender audio attached', 'sender video attached']);
    expect(calls).toEqual([]);
  });

  it('takes the seat, states others, then pushes the tracks named by kind and applies the answer', async () => {
    roster = [];
    const leg = makeLeg([
      { kind: 'audio', id: 'mic' },
      { kind: 'video', id: 'cam' },
    ]);
    leg.open();
    await leg.join();
    expect(calls).toEqual(['session', 'push audio-0,video-0']);
    expect(joined).toEqual([0]);
    expect(steps).toContain('setRemote answer');
    expect(leg.session).toBe('sess-self');
  });

  it('pulls what the roster lists, attributes the track by its mid, and answers the offer', async () => {
    roster = [{ userId: BOB.toUpperCase(), sessionId: 'sess-bob', tracks: ['audio-0'] }];
    pc.offerMids = [{ mid: 'p0', kind: 'audio', id: 'bob-audio' }];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(calls).toEqual(['session', 'push audio-0', 'pull sess-bob/audio-0', 'renegotiate']);
    expect(remote).toEqual([{ peer: BOB, id: 'bob-audio' }]);
    expect(steps).toContain(`receiver audio ${BOB}`);
    expect(steps).toContain('sender audio armed, no track yet');
    expect(failures).toEqual([]);
  });

  it('keeps two participants apart although they push the same track names', async () => {
    roster = [
      { userId: BOB, sessionId: 'sess-bob', tracks: ['audio-0'] },
      { userId: CAROL, sessionId: 'sess-carol', tracks: ['audio-0'] },
    ];
    pc.offerMids = [
      { mid: 'p0', kind: 'audio', id: 'bob-a' },
      { mid: 'p1', kind: 'audio', id: 'carol-a' },
    ];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(remote).toEqual([
      { peer: BOB, id: 'bob-a' },
      { peer: CAROL, id: 'carol-a' },
    ]);
  });

  it('never pulls a track twice, and pulls a later joiner only', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: ['audio-0'] }];
    pc.offerMids = [{ mid: 'p0', kind: 'audio', id: 'bob-a' }];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    roster.push({ userId: CAROL, sessionId: 'sess-carol', tracks: ['audio-0'] });
    pc.offerMids = [{ mid: 'p0', kind: 'audio', id: 'carol-a' }];
    await leg.syncRoster();
    expect(calls.filter((c) => c.startsWith('pull'))).toEqual([
      'pull sess-bob/audio-0',
      'pull sess-carol/audio-0',
    ]);
  });

  it('hands the seat count of each roster read to the owner at every read, and survives an owner that throws', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: [] }];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(othersSeen).toEqual([1]);
    roster = [];
    onOthersThrows = true;
    await leg.syncRoster();
    expect(othersSeen).toEqual([1, 0]);
    expect(failures).toEqual([]);
    expect(logs.some((l) => l.includes('ERROR onOthers threw'))).toBe(true);
  });

  it('reports a participant who left gone, and pulls a replaced device anew', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: ['audio-0'] }];
    pc.offerMids = [{ mid: 'p0', kind: 'audio', id: 'bob-a' }];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    roster = [{ userId: BOB, sessionId: 'sess-bob-2', tracks: ['audio-0'] }];
    pc.offerMids = [{ mid: 'p0', kind: 'audio', id: 'bob-b' }];
    await leg.syncRoster();
    expect(gone).toEqual([{ peer: BOB, id: 'bob-a' }]);
    expect(remote.map((r) => r.id)).toEqual(['bob-a', 'bob-b']);
    roster = [];
    await leg.syncRoster();
    expect(gone.map((g) => g.id)).toEqual(['bob-a', 'bob-b']);
  });

  it('ends the leg when a pulled transceiver names no request (no key may be chosen)', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: ['audio-0'] }];
    pc.offerMids = [{ mid: 'stranger', kind: 'audio', id: 'x' }];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(failures[0]).toBeInstanceOf(CallCloudflareTrackUnattributedError);
    expect(remote).toEqual([]);
    expect(pc.closed).toBe(true);
  });

  it('ends the leg when the answer lists another track than the request at that position', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: ['audio-0'] }];
    pullAnswer = () => ({
      sessionDescription: { type: 'offer', sdp: 'o' },
      tracks: [{ mid: 'p0', trackName: 'video-0' }],
    });
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(failures[0]).toBeInstanceOf(CallCloudflareStepError);
    expect((failures[0] as CallCloudflareStepError).step).toBe('pull');
  });

  it('ends the leg when Cloudflare refuses a pushed track: a call that cannot send is not a call', async () => {
    pushAnswer = { tracks: [{ trackName: 'audio-0', errorCode: 'bad' }] };
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(failures[0]).toBeInstanceOf(CallCloudflareStepError);
    expect((failures[0] as CallCloudflareStepError).step).toBe('push');
  });

  it('ends the leg once when the proxy refuses the seat (a full room)', async () => {
    api.openSession = async () => {
      throw new Error('409');
    };
    const leg = makeLeg();
    leg.open();
    await leg.join();
    await leg.syncRoster();
    expect(failures).toHaveLength(1);
    expect((failures[0] as CallCloudflareStepError).step).toBe('join');
    expect(calls).toEqual([]);
  });

  it('logs and skips a pulled track whose refusal Cloudflare stated, and asks for it again later', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: ['audio-0'] }];
    pullAnswer = () => ({ tracks: [{ trackName: 'audio-0', errorCode: 'nope' }] });
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(failures).toEqual([]);
    expect(logs.some((l) => l.includes('ERROR pull of audio-0'))).toBe(true);
    await leg.syncRoster();
    expect(calls.filter((c) => c.startsWith('pull'))).toHaveLength(2);
  });

  it('does not pull a track named by a build it does not know, and says so', async () => {
    roster = [{ userId: BOB, sessionId: 'sess-bob', tracks: ['screen-0'] }];
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(calls.some((c) => c.startsWith('pull'))).toBe(false);
    expect(logs.some((l) => l.includes('not ours to read'))).toBe(true);
  });

  it('ends the leg on a failed connection', () => {
    const leg = makeLeg();
    leg.open();
    pc.connectionState = 'failed';
    pc.onconnectionstatechange?.();
    expect(failures[0]).toBeInstanceOf(CallCloudflareConnectionFailedError);
  });

  it('gives the seat back and states how many are left; a refused leave is logged, not thrown', async () => {
    const leg = makeLeg();
    leg.open();
    await leg.join();
    expect(await leg.leave()).toBe(0);
    const leg2 = makeLeg();
    pc = new FakePc();
    leg2.open();
    await leg2.join();
    api.leave = async () => {
      throw new Error('down');
    };
    expect(await leg2.leave()).toBeNull();
    expect(logs.some((l) => l.includes('seat could not be given back'))).toBe(true);
  });

  it('a hang-up while the seat is being taken releases the session id that arrives late', async () => {
    const leg = makeLeg();
    leg.open();
    let seat!: (v: { sessionId: string; others: number }) => void;
    api.openSession = () => {
      calls.push('session');
      return new Promise((resolve) => (seat = resolve));
    };
    const joining = leg.join();
    await vi.waitFor(() => expect(calls).toEqual(['session']));
    const leaving = leg.leave();
    // The open is still in flight: nothing was released yet, and leave has not resolved.
    expect(calls).toEqual(['session']);
    seat({ sessionId: 'late-sess', others: 2 });
    await joining;
    expect(await leaving).toBe(0);
    expect(calls).toEqual(['session', 'leave']);
    // The late seat was never announced nor pushed on a closed leg.
    expect(joined).toEqual([]);
  });

  it('drops a step after the leg ended', async () => {
    const leg = makeLeg();
    leg.open();
    leg.close();
    await leg.syncRoster();
    expect(calls).toEqual([]);
  });
});
