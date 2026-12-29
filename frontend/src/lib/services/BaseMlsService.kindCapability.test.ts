vi.mock('$lib/services/TauriMlsService', () => ({ TauriMlsService: class {} }));
vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));

import { BaseMlsService } from './BaseMlsService';
import { ConversationKindUnsupportedError } from '$lib/mls-client/conversationKind';
import type { ConversationKindReading } from '$lib/mls-client/conversationKind';

/**
 * THE PRE-STAGE QUESTION OF A MARKED CONVERSATION: which devices cannot join it because their
 * KeyPackage lacks the conversation-kind capability. Unmarked groups (every group while the marker
 * gate is shut) are never judged; an unreadable package counts as lacking.
 */
type Proto = {
  deviceKeyPackagesLackingKind: (
    g: string,
    d: Array<{ deviceId: string; keyPackage: Uint8Array }>
  ) => Promise<string[]>;
  refuseKeyPackageLackingKind: (
    g: string,
    d: { deviceId: string; keyPackage: Uint8Array }
  ) => Promise<void>;
};
const proto = BaseMlsService.prototype as unknown as Proto;

const OLD = new Uint8Array([1]);
const NEW = new Uint8Array([2]);
const BAD = new Uint8Array([3]);

function ctx(reading: ConversationKindReading) {
  const self = {
    getConversationKind: vi.fn(async () => reading),
    keyPackageListsConversationKind: vi.fn(async (kp: Uint8Array) => {
      if (kp === BAD) throw new Error('unreadable');
      return kp === NEW;
    }),
    deviceKeyPackagesLackingKind: proto.deviceKeyPackagesLackingKind,
  };
  return self;
}

describe('deviceKeyPackagesLackingKind', () => {
  const devices = [
    { deviceId: 'old', keyPackage: OLD },
    { deviceId: 'new', keyPackage: NEW },
    { deviceId: 'bad', keyPackage: BAD },
  ];

  it('names the devices whose package lacks the type (or cannot be read) in a marked group', async () => {
    const c = ctx({ state: 'group' });
    expect(await proto.deviceKeyPackagesLackingKind.call(c, 'g', devices)).toEqual(['old', 'bad']);
  });

  it('judges nobody in an unmarked group - inert while the gate is shut', async () => {
    const c = ctx({ state: 'absent' });
    expect(await proto.deviceKeyPackagesLackingKind.call(c, 'g', devices)).toEqual([]);
    expect(c.keyPackageListsConversationKind).not.toHaveBeenCalled();
  });

  it('judges nobody when the marker is unreadable (nothing is claimed from it)', async () => {
    const c = ctx({ state: 'unreadable' });
    expect(await proto.deviceKeyPackagesLackingKind.call(c, 'g', devices)).toEqual([]);
  });
});

describe('refuseKeyPackageLackingKind', () => {
  it('throws the typed error for a lacking device in a marked group', async () => {
    const c = ctx({ state: 'group' });
    await expect(
      proto.refuseKeyPackageLackingKind.call(c, 'g-1234567', { deviceId: 'old', keyPackage: OLD })
    ).rejects.toBeInstanceOf(ConversationKindUnsupportedError);
  });

  it('lets a current device through', async () => {
    const c = ctx({ state: 'group' });
    await expect(
      proto.refuseKeyPackageLackingKind.call(c, 'g', { deviceId: 'new', keyPackage: NEW })
    ).resolves.toBeUndefined();
  });
});
