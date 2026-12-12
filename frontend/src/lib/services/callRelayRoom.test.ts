import { beforeEach, describe, expect, it, vi } from 'vitest';

const logs: string[] = [];
vi.mock('../utils/sessionLog', () => ({ appendLog: (l: string) => logs.push(l) }));

import { CallRelayRoom, type CallRelayRoomOwner, type CallRelayTile } from './callRelayRoom';
import type { CallCloudflareApi } from './callCloudflareLeg';

class FakeStream {
  private readonly tracks: { id: string }[] = [];
  addTrack(t: { id: string }) {
    this.tracks.push(t);
  }
  removeTrack(t: { id: string }) {
    this.tracks.splice(this.tracks.indexOf(t), 1);
  }
  getTracks() {
    return [...this.tracks];
  }
}
vi.stubGlobal('MediaStream', FakeStream);

class FakeTransceiver {
  mid: string | null = '0';
  readonly sender = {
    track: null as unknown,
    getParameters: () => ({ encodings: [{}] }),
    setParameters: async () => {},
  };
  readonly receiver = {};
  constructor(public kind: string) {}
}
class FakePc {
  signalingState = 'stable';
  connectionState = 'new';
  ontrack: ((e: unknown) => void) | null = null;
  onconnectionstatechange: (() => void) | null = null;
  addTransceiver(track: { kind: string }) {
    return new FakeTransceiver(track.kind);
  }
  getSenders() {
    return [];
  }
  close() {}
}

let tiles: CallRelayTile[][];
let scopes: { epoch: number; tag: string; receivePeer?: string }[];
let others: number[];
let failed: Error[];

function owner(): CallRelayRoomOwner {
  return {
    createPeerConnection: () => new FakePc() as unknown as RTCPeerConnection,
    holdVideoCodec: () => undefined,
    attachSenderTransform: (scope) => scopes.push(scope),
    attachReceiverTransform: (scope) => scopes.push(scope),
    senderCreated: () => {},
    cameraRefused: () => {},
    onJoined: () => {},
    onOthers: (n) => others.push(n),
    onTiles: (t) => tiles.push(t),
    onConnectionState: () => {},
    onFailed: (e) => failed.push(e),
  };
}

const api = {
  openSession: async () => ({ sessionId: 's', others: 0 }),
  pushTracks: async () => ({ sessionDescription: { type: 'answer', sdp: 'a' }, tracks: [] }),
  pullTracks: async () => ({}),
  renegotiate: async () => ({}),
  roster: async () => ({ participants: [], others: 0 }),
  leave: async () => ({ others: 0 }),
} as unknown as CallCloudflareApi;

function makeRoom(epoch = 7) {
  return new CallRelayRoom(
    'self',
    epoch,
    { stream: {} as MediaStream, tracks: [{ kind: 'audio', id: 'mic' }] as MediaStreamTrack[] },
    api,
    owner()
  );
}

beforeEach(() => {
  logs.length = 0;
  tiles = [];
  scopes = [];
  others = [];
  failed = [];
});

describe('CallRelayRoom', () => {
  it('scopes the sender transform to the connection epoch, before any request', () => {
    const room = makeRoom(7);
    room.open();
    expect(scopes).toEqual([{ tag: ' [cf]', epoch: 7 }]);
  });

  it('is proven only when BOTH sides were seen, and says which note completed the proof', () => {
    const room = makeRoom();
    expect(room.proven).toBe(false);
    expect(room.noteEvidence('sender')).toBe(false);
    expect(room.receiverProven).toBe(false);
    expect(room.noteEvidence('receiver')).toBe(true);
    expect(room.proven).toBe(true);
    expect(room.noteEvidence('receiver')).toBe(false);
  });
});
