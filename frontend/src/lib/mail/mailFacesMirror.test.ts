import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
const runtime = vi.hoisted(() => ({ android: true, ios: false }));
const avatars = vi.hoisted(() => ({ forgotten: 0, member: [] as string[] }));
const gate = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/utils/avatarMirror', () => ({
  forgetMirroredAvatars: () => {
    avatars.forgotten++;
  },
  forgetMirroredAvatar: (id: string) => {
    avatars.member.push(id);
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailWatchSwitch.svelte', () => ({ mailNotificationsWanted: () => gate.on }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => runtime.android,
  isIosTauriRuntime: () => runtime.ios,
}));

import { Log } from '$lib/utils/Log';
import { forgetMailFaceOf, forgetMailFacesMirror, mirrorMailFaces } from './mailFacesMirror';
import { mailMirrorGeneration } from './mailSenderMembers';

beforeEach(() => {
  invoke.mockReset();
  invoke.mockResolvedValue({ outcome: 'stored', held: 1 });
  runtime.android = true;
  runtime.ios = false;
  avatars.forgotten = 0;
  avatars.member = [];
  gate.on = true;
});

describe('mirrorMailFaces', () => {
  it("hands the native notice the members the lookup found, under the reader's id", async () => {
    await mirrorMailFaces('u1', { 'bob@etu.emse.fr': 'member-bob' });
    expect(invoke).toHaveBeenCalledWith('mail_faces_remember', {
      userId: 'u1',
      faces: { 'bob@etu.emse.fr': 'member-bob' },
      removed: [],
    });
  });

  it('carries the removals the lookup answered "no member" for, even with nothing found', async () => {
    await mirrorMailFaces('u1', {}, ['gone@etu.emse.fr']);
    expect(invoke).toHaveBeenCalledWith('mail_faces_remember', {
      userId: 'u1',
      faces: {},
      removed: ['gone@etu.emse.fr'],
    });
  });

  it('writes nothing off Android, for no reader, or with nothing found', async () => {
    runtime.android = false;
    await mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' });
    runtime.android = true;
    await mirrorMailFaces(null, { 'a@etu.emse.fr': 'm' });
    await mirrorMailFaces('u1', {});
    expect(invoke).not.toHaveBeenCalled();
  });

  it('says a refused write and a missing key, and never throws', async () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    invoke.mockResolvedValueOnce({ outcome: 'noKey' });
    await mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' });
    invoke.mockRejectedValueOnce(new Error('disk'));
    await expect(mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' })).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('an erasure lands after every write sent before it', async () => {
    const order: string[] = [];
    // The write is held open by a gate (no clock): without the queue the erasure would overtake it.
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => {
      release = r;
    });
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'mail_faces_remember') await gate;
      order.push(cmd);
      return cmd === 'mail_faces_forget' ? true : { outcome: 'stored', held: 1 };
    });
    void mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' });
    const forgotten = forgetMailFacesMirror('u1');
    release();
    await forgotten;
    expect(order).toEqual(['mail_faces_remember', 'mail_faces_forget']);
  });
});

describe('forgetMailFacesMirror', () => {
  it("erases the leaving account's map", async () => {
    invoke.mockResolvedValue(true);
    await forgetMailFacesMirror('u1');
    expect(invoke).toHaveBeenCalledWith('mail_faces_forget', {
      userId: 'u1',
      generation: mailMirrorGeneration(),
    });
  });

  it('is nothing off Android or for nobody, and says a refused erasure', async () => {
    runtime.android = false;
    await forgetMailFacesMirror('u1');
    runtime.android = true;
    await forgetMailFacesMirror(null);
    expect(invoke).not.toHaveBeenCalled();
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    invoke.mockRejectedValue(new Error('locked'));
    await forgetMailFacesMirror('u1');
    expect(warn).toHaveBeenCalledWith('MAIL-FACE', expect.stringContaining('NOT erased'));
  });
});

describe('the switch gate (owner decision, 2026-12-20)', () => {
  it('writes no map while new-mail notifications are off, and not a write queued before the switch off', async () => {
    gate.on = false;
    await mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' });
    expect(invoke).not.toHaveBeenCalled();
    // Queued while on, run after the switch went off: the job asks the gate again.
    gate.on = true;
    const queued = mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' });
    gate.on = false;
    await queued;
    expect(invoke).not.toHaveBeenCalled();
  });
});

describe('on iOS', () => {
  it('writes no map, and an erasure bumps the generation and forgets the mirrored faces', async () => {
    runtime.android = false;
    runtime.ios = true;
    await mirrorMailFaces('u1', { 'a@etu.emse.fr': 'm' });
    expect(invoke).not.toHaveBeenCalled();
    invoke.mockResolvedValue(true);
    const before = mailMirrorGeneration();
    await forgetMailFacesMirror('u1');
    expect(mailMirrorGeneration()).toBe(before + 1);
    expect(invoke).toHaveBeenCalledWith('mail_faces_forget', {
      userId: 'u1',
      generation: before + 1,
    });
    expect(avatars.forgotten).toBe(1);
  });

  it('forgets one former member face, and only on iOS', async () => {
    invoke.mockResolvedValue(true);
    await forgetMailFaceOf('m1');
    expect(invoke).not.toHaveBeenCalled();
    runtime.android = false;
    runtime.ios = true;
    await forgetMailFaceOf('m1');
    expect(invoke).toHaveBeenCalledWith('mail_face_forget_member', { userId: 'm1' });
    expect(avatars.member).toEqual(['m1']);
  });
});
