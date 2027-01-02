// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const DEVICE_KEY = vi.hoisted(() => btoa('k'.repeat(32)));
vi.mock('$lib/utils/graine/runtime', () => ({
  requireGraineRuntime: () => ({ deviceKey: () => DEVICE_KEY }),
}));
// Names are a profile read nothing here is about: every id draws as itself.
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveDisplayNames: async () => (id: string) => id,
}));

import { canari } from '$lib/proto/canari.js';
import { sealForHandover } from '$lib/mls-client/frameFromAnyTab';
import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { sendVisibleNotice, type NoticeWriter } from './visibleNotices';

/**
 * A FOLLOWER TAB RECORDS THE PROOF THE LEADER VERIFIED, and never re-verifies it: its copy of the MLS
 * state misses a group the leader joined since, so a check against it drops a good proof on the
 * ordinary multi-tab path (create a group from a follower, then rename it).
 */
describe('the own notice of a follower tab', () => {
  it('keeps the proof though its own tree does not hold the group', async () => {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.getDeviceId).mockReturnValue('dev-a');
    const memberSignatureKey = vi.fn().mockRejectedValue(new Error('GroupNotFound'));
    Object.assign(mlsService, { memberSignatureKey });
    const proof = canari.AuthorProof.encode(
      canari.AuthorProof.create({
        version: 1,
        author: 'alice:dev-a',
        signature: new Uint8Array(64),
      })
    ).finish();
    vi.spyOn(mlsGestureHost(), 'runsHere').mockReturnValue(false);
    vi.spyOn(mlsGestureHost(), 'handOver').mockImplementation(
      async () =>
        ({
          status: 'done',
          value: { receivedAt: 5, authorProof: await sealForHandover(proof) },
        }) as never
    );
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const addMessageToChat = vi.fn<NoticeWriter>(async () => {});

    await sendVisibleNotice(
      mlsService,
      'group-joined-later',
      'groupRenamed',
      { newName: 'x' },
      { contactName: 'c', actor: 'alice', addMessageToChat }
    );

    expect(addMessageToChat.mock.calls[0][3]?.authorship).toBeDefined();
    expect(memberSignatureKey).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});
