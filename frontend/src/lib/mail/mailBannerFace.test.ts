import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.hoisted(() => vi.fn());
const runtime = vi.hoisted(() => ({ ios: true }));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));
vi.mock('$lib/utils/appVersion', () => ({ isIosTauriRuntime: () => runtime.ios }));

import { Log } from '$lib/utils/Log';
import { bannerFaceAttachments } from './mailBannerFace';

beforeEach(() => {
  invoke.mockReset();
  runtime.ios = true;
});

describe('bannerFaceAttachments', () => {
  it("is the plugin's attachment of the copy Rust made", async () => {
    invoke.mockResolvedValue('file:///cache/notice_faces/avatar_m1-0.png');
    expect(await bannerFaceAttachments('m1')).toEqual([
      { id: 'sender-face', url: 'file:///cache/notice_faces/avatar_m1-0.png' },
    ]);
    expect(invoke).toHaveBeenCalledWith('mail_notice_face', { userId: 'm1' });
  });

  it('asks nothing for a stranger or off iOS (the desktop plugin ignores attachments)', async () => {
    expect(await bannerFaceAttachments(undefined)).toBeUndefined();
    runtime.ios = false;
    expect(await bannerFaceAttachments('m1')).toBeUndefined();
    expect(invoke).not.toHaveBeenCalled();
  });

  it('is nothing for a member whose face was never mirrored', async () => {
    invoke.mockResolvedValue(null);
    expect(await bannerFaceAttachments('m1')).toBeUndefined();
  });

  it('says a failed copy at warn and never throws', async () => {
    invoke.mockRejectedValue(new Error('disk full'));
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    expect(await bannerFaceAttachments('m1')).toBeUndefined();
    expect(warn).toHaveBeenCalledWith('MAIL-FACE', expect.stringContaining('disk full'));
  });
});
