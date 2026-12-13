import { describe, expect, it } from 'vitest';
import { callKeyId } from './callFrameAad';
import {
  CALL_GROUP_MEDIA_EXPORT_LABEL,
  CALL_MEDIA_EXPORT_LABEL,
  deriveCallKeys,
  deriveGroupCallKeys,
  deriveGroupCallKeysAt,
  deriveGroupCallKeysForRoster,
  deriveSenderKeyAt,
  deriveSenderKey,
  directionContext,
  keyFingerprint,
  senderContext,
  type ExportSecret,
  type ExportSecretAtEpoch,
} from './callKeys';

/**
 * A deterministic stand-in for the MLS exporter: a different secret for every (group, label,
 * context), the same secret for the same inputs - which is all the derivation relies on.
 */
const exporter: ExportSecret = async (groupId, label, context) => {
  const input = new TextEncoder().encode(
    `${groupId}/${label}/${new TextDecoder().decode(context)}`
  );
  return new Uint8Array(await crypto.subtle.digest('SHA-256', input));
};

describe('deriveCallKeys', () => {
  it('gives the two ends the same two keys, each sending with the one the other receives with', async () => {
    const caller = await deriveCallKeys(exporter, 'g', 'room-1', 'caller');
    const callee = await deriveCallKeys(exporter, 'g', 'room-1', 'callee');

    expect(caller.send).toEqual(callee.receive);
    expect(caller.receive).toEqual(callee.send);
    expect(caller.send).not.toEqual(caller.receive);
  });

  it('exports both keys with the v2 label, `<callId>|<sender role>` as context, 32 bytes each', async () => {
    const seen: string[] = [];
    const spy: ExportSecret = async (g, label, context, len) => {
      seen.push(`${label}:${new TextDecoder().decode(context)}:${len}`);
      return exporter(g, label, context, len);
    };
    await deriveCallKeys(spy, 'g', 'room-1', 'callee');
    expect(CALL_MEDIA_EXPORT_LABEL).toBe('mls-webrtc-media-v2');
    expect(seen.sort()).toEqual([
      'mls-webrtc-media-v2:room-1|callee:32',
      'mls-webrtc-media-v2:room-1|caller:32',
    ]);
  });

  it('encodes the context as the UTF-8 bytes of `<callId>|<role>` (the wire both ends must agree on)', () => {
    expect(Array.from(directionContext('r1', 'caller'))).toEqual(
      Array.from(new TextEncoder().encode('r1|caller'))
    );
  });

  it('gives another call other keys', async () => {
    const one = await deriveCallKeys(exporter, 'g', 'room-1', 'caller');
    const two = await deriveCallKeys(exporter, 'g', 'room-2', 'caller');
    expect(one.send).not.toEqual(two.send);
    expect(one.receive).not.toEqual(two.receive);
  });

  it('copies what the exporter returned: a buffer reused by the exporter cannot change a key', async () => {
    const shared = new Uint8Array(32);
    const reusing: ExportSecret = async (_g, _l, context) => {
      shared.fill(context[context.length - 1]);
      return shared;
    };
    const keys = await deriveCallKeys(reusing, 'g', 'room-1', 'caller');
    expect(keys.send).not.toEqual(keys.receive);
  });

  it('zeroes every buffer the exporter returned once the key is copied out of it', async () => {
    const returned: Uint8Array[] = [];
    const tracking: ExportSecret = async (g, label, context, len) => {
      const out = await exporter(g, label, context, len);
      returned.push(out);
      return out;
    };
    const keys = await deriveCallKeys(tracking, 'g', 'room-1', 'caller');
    expect(returned).toHaveLength(2);
    for (const buffer of returned) expect(buffer.every((b) => b === 0)).toBe(true);
    expect(keys.send.some((b) => b !== 0)).toBe(true);
    expect(keys.receive.some((b) => b !== 0)).toBe(true);
  });
});

describe('deriveGroupCallKeys - one key per sender (WP-GC1)', () => {
  const users = ['alice', 'bob', 'carol', 'dave'];

  it('gives every participant the same key for each sender: what one sends with, every other opens with', async () => {
    const keys = await Promise.all(
      users.map((u) =>
        deriveGroupCallKeys(
          exporter,
          'g',
          'room-1',
          u,
          users.filter((p) => p !== u)
        )
      )
    );
    for (const [i, sender] of users.entries()) {
      for (const j of users.keys()) {
        if (i === j) continue;
        expect(keys[j].receive.get(sender)).toEqual(keys[i].send);
      }
      expect(keys[i].receive.has(sender)).toBe(false);
      expect(keys[i].receive.size).toBe(users.length - 1);
    }
    // N distinct keys: no two senders share a nonce space.
    expect(new Set(keys.map((k) => Array.from(k.send).join(','))).size).toBe(users.length);
  });

  it('exports with the group label and `<callId>|<userId>` - never the 1:1 label or a role context', async () => {
    const seen: string[] = [];
    const spy: ExportSecret = async (g, label, context, len) => {
      seen.push(`${label}:${new TextDecoder().decode(context)}:${len}`);
      return exporter(g, label, context, len);
    };
    await deriveGroupCallKeys(spy, 'g', 'room-1', 'alice', ['bob', 'carol']);
    expect(CALL_GROUP_MEDIA_EXPORT_LABEL).toBe('mls-webrtc-media-group-v1');
    expect(CALL_GROUP_MEDIA_EXPORT_LABEL).not.toBe(CALL_MEDIA_EXPORT_LABEL);
    expect(seen).toEqual([
      'mls-webrtc-media-group-v1:room-1|alice:32',
      'mls-webrtc-media-group-v1:room-1|bob:32',
      'mls-webrtc-media-group-v1:room-1|carol:32',
    ]);
  });

  it('lowercases the user id, and skips this user and a duplicate in the peer list', async () => {
    const keys = await deriveGroupCallKeys(exporter, 'g', 'room-1', 'Alice', [
      'BOB',
      'bob',
      'alice',
    ]);
    expect([...keys.receive.keys()]).toEqual(['bob']);
    expect(Array.from(senderContext('r1', 'BoB'))).toEqual(
      Array.from(new TextEncoder().encode('r1|bob'))
    );
  });

  it('a late participant key from deriveSenderKey is the one the others derived up front', async () => {
    const alice = await deriveGroupCallKeys(exporter, 'g', 'room-1', 'alice', ['bob']);
    const dave = await deriveSenderKey(exporter, 'g', 'room-1', 'dave');
    const daveOwn = await deriveGroupCallKeys(exporter, 'g', 'room-1', 'dave', ['alice']);
    expect(dave).toEqual(daveOwn.send);
    expect(daveOwn.receive.get('alice')).toEqual(alice.send);
  });

  it('a 1:1 role key and a group sender key never coincide - the 1:1 wire is unchanged', async () => {
    const direct = await deriveCallKeys(exporter, 'g', 'room-1', 'caller');
    const group = await deriveSenderKey(exporter, 'g', 'room-1', 'caller');
    expect(group).not.toEqual(direct.send);
    expect(group).not.toEqual(direct.receive);
  });

  it('zeroes every buffer the exporter returned', async () => {
    const returned: Uint8Array[] = [];
    const tracking: ExportSecret = async (g, label, context, len) => {
      const out = await exporter(g, label, context, len);
      returned.push(out);
      return out;
    };
    await deriveGroupCallKeys(tracking, 'g', 'room-1', 'alice', ['bob', 'carol']);
    expect(returned).toHaveLength(3);
    for (const buffer of returned) expect(buffer.every((b) => b === 0)).toBe(true);
  });
});

describe('keyFingerprint', () => {
  // Bytes 1..32: the key of the worker's known-answer vectors (`encryption.worker.test.ts`).
  const key = Uint8Array.from({ length: 32 }, (_, i) => i + 1);

  it('is the first 4 bytes of the SHA-256 of the key, in hex (a known answer)', async () => {
    // sha256(01..20) computed with node:crypto, outside WebCrypto.
    expect(await keyFingerprint(key)).toBe('ae216c2e');
  });

  it('never prints the key bytes themselves - what the old fp= line did', async () => {
    expect(await keyFingerprint(key)).not.toBe('01020304');
  });

  it('is the same for the same key on two devices, and differs for another key', async () => {
    expect(await keyFingerprint(Uint8Array.from(key))).toBe(await keyFingerprint(key));
    const other = Uint8Array.from(key);
    other[31] ^= 1;
    expect(await keyFingerprint(other)).not.toBe(await keyFingerprint(key));
  });
});

/** An exporter whose secret depends on the epoch the group is at, and that REPORTS that epoch. */
function epochExporter(epochRef: { epoch: number }): ExportSecretAtEpoch {
  return async (groupId, label, context, len) => {
    const epoch = epochRef.epoch;
    return { secret: await exporter(`${groupId}@${epoch}`, label, context, len), epoch };
  };
}

describe('the call key follows the epoch', () => {
  it('callKeyId is the low 16 bits of the epoch', () => {
    expect(callKeyId(7)).toBe(7);
    expect(callKeyId(0x10007)).toBe(7);
    expect(callKeyId(0xffff)).toBe(0xffff);
  });

  it('a member admitted at E+1 derives the same key as the others at E+1, and not the epoch-E one', async () => {
    const group = { epoch: 7 };
    const at7 = await deriveGroupCallKeysAt(epochExporter(group), 'g', 'c', 'alice', ['bob']);
    group.epoch = 8;
    const alice = await deriveGroupCallKeysAt(epochExporter(group), 'g', 'c', 'alice', [
      'bob',
      'dave',
    ]);
    // Dave joins by Welcome at epoch 8: his first derivation is at 8.
    const dave = await deriveGroupCallKeysAt(epochExporter(group), 'g', 'c', 'dave', [
      'alice',
      'bob',
    ]);
    expect(dave.epoch).toBe(8);
    expect(dave.keyId).toBe(8);
    expect(dave.receive.get('alice')).toEqual(alice.send);
    expect(dave.send).toEqual(alice.receive.get('dave'));
    expect(at7.keyId).toBe(7);
    expect(at7.send).not.toEqual(alice.send);
  });

  it('discards an export set whose exports report two epochs and derives again, at ONE epoch', async () => {
    const group = { epoch: 7 };
    const inner = epochExporter(group);
    let first = true;
    // The commit lands after the first export: the second reports epoch 8.
    const racing: ExportSecretAtEpoch = async (g, l, c, n) => {
      const out = await inner(g, l, c, n);
      if (first) {
        first = false;
        group.epoch = 8;
      }
      return out;
    };
    const keys = await deriveGroupCallKeysAt(racing, 'g', 'c', 'alice', ['bob']);
    expect(keys.epoch).toBe(8);
    const clean = await deriveGroupCallKeysAt(inner, 'g', 'c', 'alice', ['bob']);
    expect(keys.send).toEqual(clean.send);
    expect(keys.receive.get('bob')).toEqual(clean.receive.get('bob'));
  });

  it('takes the key id from the epoch the export REPORTS, never from a separate read', async () => {
    // An exporter that answers epoch 0x10009 whatever any cache says: the id is its low 16 bits.
    const exportAt: ExportSecretAtEpoch = async (g, l, c, n) => ({
      secret: await exporter(g, l, c, n),
      epoch: 0x10009,
    });
    const keys = await deriveGroupCallKeysAt(exportAt, 'g', 'c', 'alice', ['bob']);
    expect(keys.epoch).toBe(0x10009);
    expect(keys.keyId).toBe(9);
  });

  it('deriveSenderKeyAt reports the epoch it exported at', async () => {
    const group = { epoch: 12 };
    const { key, epoch } = await deriveSenderKeyAt(epochExporter(group), 'g', 'c', 'bob');
    expect(epoch).toBe(12);
    expect(key).toHaveLength(32);
  });
});

describe('deriveGroupCallKeysForRoster', () => {
  it('derives again when the roster changed under the export, so an admitted member is keyed', async () => {
    const group = { epoch: 7 };
    const inner = epochExporter(group);
    let roster = ['alice', 'bob'];
    let reads = 0;
    // The commit adding dave lands while the keys are exported: the roster read after it differs.
    const readPeers = async () => {
      reads++;
      return roster;
    };
    const racing: ExportSecretAtEpoch = async (g, l, c, n) => {
      const out = await inner(g, l, c, n);
      if (group.epoch === 7) {
        group.epoch = 8;
        roster = ['alice', 'bob', 'dave'];
      }
      return out;
    };
    const keys = await deriveGroupCallKeysForRoster(readPeers, racing, 'g', 'c', 'alice');
    expect(keys.epoch).toBe(8);
    expect([...keys.receive.keys()].sort()).toEqual(['bob', 'dave']);
    expect(reads).toBeGreaterThanOrEqual(4);
  });

  it('settles on the first pass when the roster does not move', async () => {
    const group = { epoch: 3 };
    let reads = 0;
    const keys = await deriveGroupCallKeysForRoster(
      async () => {
        reads++;
        return ['alice', 'Bob'];
      },
      epochExporter(group),
      'g',
      'c',
      'alice'
    );
    expect(reads).toBe(2);
    expect([...keys.receive.keys()]).toEqual(['bob']);
  });
});
