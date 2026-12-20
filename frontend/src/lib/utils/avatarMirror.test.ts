import { readFileSync } from 'node:fs';
import { resolve, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The foreground -> notification avatar mirror: the WebView's call, the Rust command it reaches,
 * and the Kotlin reader whose FILE NAME both must agree on. Three toolchains, one file name - so the
 * name is pinned here, where all three sources can be read at once.
 */
const invoke = vi.fn();
let android = true;
let ios = false;
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('$lib/utils/appVersion', () => ({
  isMobileTauriRuntime: () => android || ios,
  isAndroidTauriRuntime: () => android,
}));
const gate = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'reader' }));

const {
  noteMailSenderMembers,
  clearMailSenderMembers,
  bumpMailMirrorGeneration,
  registerMirrorGate,
} = await import('$lib/mail/mailSenderMembers');
registerMirrorGate(() => gate.on);
const { mirrorAvatarToNative, forgetMirroredAvatars } = await import('./avatarMirror');

const here = dirname(fileURLToPath(import.meta.url));
const TAURI = resolve(here, '../../../src-tauri');
const rust = readFileSync(join(TAURI, 'src/commands/notifications.rs'), 'utf8');
const libRs = readFileSync(join(TAURI, 'src/lib.rs'), 'utf8');
const KOTLIN_DIR = join(TAURI, 'gen/android/app/src/main/java/fr/emse/canari');
const kotlin = readFileSync(join(KOTLIN_DIR, 'CanariFirebaseMessagingService.kt'), 'utf8');
// The face's file name is spelled in the shared icon helper, which the chat push and the mail notice read.
const avatarRulesKt = readFileSync(join(KOTLIN_DIR, 'avatar/AvatarIconRules.kt'), 'utf8');
const avatarIconKt = readFileSync(join(KOTLIN_DIR, 'AvatarIcon.kt'), 'utf8');
const avatarSvelte = readFileSync(join(here, '../components/shared/Avatar.svelte'), 'utf8');

beforeEach(() => {
  invoke.mockReset();
  android = true;
  ios = false;
  gate.on = true;
  clearMailSenderMembers();
  forgetMirroredAvatars();
});

const JPEG = () => new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0x10])]);

describe('mirrorAvatarToNative', () => {
  it('sends the bytes as one base64 string, in the arguments the command declares', async () => {
    // NOT a raw invoke body: Android's IPC hands a typed array over as JSON, and the raw-body
    // version was refused on the Mi 9T ("the body is not raw bytes"). NOT a number array either:
    // that is ~3.6 JSON characters and one JS number per byte, on the main thread.
    invoke.mockResolvedValue(undefined);
    await mirrorAvatarToNative('user-1', JPEG());
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith('store_avatar_mirror', {
      userId: 'user-1',
      dataB64: '/9j/4AAQ',
      generation: expect.any(Number),
    });
    expect(rust).toMatch(
      /fn store_avatar_mirror\(\s*app: tauri::AppHandle,\s*user_id: String,\s*data_b64: String,/
    );
  });

  it('writes the same face once per process, however many salons draw it (Pixel 6a, 2026-10-13)', async () => {
    // The store build re-mirrored every face on every salon open - 50 writes for "general", the
    // same 50 on every repeat - because each mount revalidates and receives the same bytes again.
    invoke.mockResolvedValue(undefined);
    for (let open = 0; open < 4; open++) {
      await Promise.all([
        mirrorAvatarToNative('user-1', JPEG()),
        mirrorAvatarToNative('user-2', JPEG()),
      ]);
    }
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('writes again when the photo changed, and after a write that failed', async () => {
    invoke.mockRejectedValueOnce(new Error('disk full')).mockResolvedValue(undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await mirrorAvatarToNative('user-1', JPEG());
    await mirrorAvatarToNative('user-1', JPEG());
    await mirrorAvatarToNative('user-1', JPEG());
    await mirrorAvatarToNative('user-1', new Blob([new Uint8Array([0xff, 0xd8, 0xff, 0xe1])]));
    // failed, retried and landed, skipped, changed photo
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it('writes a face again once the factory wipe has forgotten it', async () => {
    invoke.mockResolvedValue(undefined);
    await mirrorAvatarToNative('user-1', JPEG());
    forgetMirroredAvatars();
    await mirrorAvatarToNative('user-1', JPEG());
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it('asks nothing off Android, and nothing for a face with no owner', async () => {
    android = false;
    await mirrorAvatarToNative('user-1', new Blob([new Uint8Array([1])]));
    android = true;
    await mirrorAvatarToNative('  ', new Blob([new Uint8Array([1])]));
    expect(invoke).not.toHaveBeenCalled();
  });

  it('on iOS mirrors a face ONLY for a member the Mail screen matched to a sender', async () => {
    android = false;
    ios = true;
    invoke.mockResolvedValue(undefined);
    await mirrorAvatarToNative('user-1', JPEG());
    expect(invoke).not.toHaveBeenCalled();
  });

  it('on iOS keeps no face while new-mail notifications are off (owner decision, 2026-12-20)', async () => {
    android = false;
    ios = true;
    noteMailSenderMembers(['user-1']);
    gate.on = false;
    invoke.mockResolvedValue(undefined);
    await mirrorAvatarToNative('user-1', JPEG());
    expect(invoke).not.toHaveBeenCalled();
  });

  it('on iOS a store whose bytes were being read when an erase came is dropped, not written', async () => {
    android = false;
    ios = true;
    noteMailSenderMembers(['user-0', 'user-1']);
    invoke.mockResolvedValue(undefined);
    // The page load's first store seeds the counter; this one must then capture it synchronously.
    await mirrorAvatarToNative('user-0', JPEG());
    invoke.mockClear();
    let open: () => void = () => {};
    const gateOpen = new Promise<void>((r) => {
      open = r;
    });
    const slow = JPEG();
    const read = slow.arrayBuffer.bind(slow);
    slow.arrayBuffer = async () => {
      await gateOpen;
      return read();
    };
    const pending = mirrorAvatarToNative('user-1', slow);
    // The sign-out / block / switch off lands while the blob is still being read.
    bumpMailMirrorGeneration();
    open();
    await pending;
    expect(invoke).not.toHaveBeenCalled();
  });

  it('a page that reloaded (counter back at 0) seeds from the native minimum and is not refused for ever', async () => {
    android = false;
    ios = true;
    vi.resetModules();
    const members = await import('$lib/mail/mailSenderMembers');
    members.registerMirrorGate(() => true);
    members.noteMailSenderMembers(['user-1']);
    const fresh = await import('./avatarMirror');
    // Rust already holds a minimum of 7 (an earlier switch off and on); this page starts at 0.
    invoke.mockImplementation(async (cmd: string) =>
      cmd === 'mail_mirror_generation' ? 7 : undefined
    );
    await fresh.mirrorAvatarToNative('user-1', JPEG());
    expect(invoke).toHaveBeenCalledWith('mail_mirror_generation');
    expect(invoke).toHaveBeenCalledWith('store_avatar_mirror', {
      userId: 'user-1',
      dataB64: '/9j/4AAQ',
      generation: 7,
    });
  });

  it('mirrors on iOS too: the new-mail banner attaches the file', async () => {
    android = false;
    ios = true;
    noteMailSenderMembers(['user-1']);
    invoke.mockResolvedValue(undefined);
    await mirrorAvatarToNative('user-1', JPEG());
    expect(invoke).toHaveBeenCalledWith('store_avatar_mirror', {
      userId: 'user-1',
      dataB64: '/9j/4AAQ',
      generation: expect.any(Number),
    });
  });

  it('says so when the native side refuses, and never throws', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValue(new Error('3 bytes that are not an image'));
    await expect(
      mirrorAvatarToNative('user-1', new Blob([new Uint8Array([1, 2, 3])]))
    ).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[AVATAR_MIRROR] store failed'));
  });
});

describe('the three halves agree', () => {
  it('registers the command', () => {
    expect(libRs).toContain('store_avatar_mirror,');
    expect(rust).toContain('pub(crate) fn store_avatar_mirror(');
  });

  it('spells the file name the Kotlin reader reads', () => {
    // Kotlin: every char outside [a-zA-Z0-9_-] becomes `_`, the first 40 are kept, `avatar_` + `.jpg`.
    expect(avatarRulesKt).toContain(
      'val safeId = userId.replace(Regex("[^a-zA-Z0-9_-]"), "_").take(40)'
    );
    expect(avatarRulesKt).toContain('return "avatar_$safeId"');
    expect(avatarIconKt).toContain('File(filesDir, "${avatarFileStem(userId)}.jpg")');
    // ...and the chat push reads the file through that one helper, not a second spelling.
    expect(kotlin).toContain('AvatarIcon.cacheFile(filesDir, userId)');
    expect(kotlin).not.toContain('"avatar_$safeId');
    expect(rust).toContain("if c.is_ascii_alphanumeric() || c == '_' || c == '-' {");
    expect(rust).toContain('.take(40)');
    expect(rust).toContain('format!("avatar_{safe}")');
    expect(rust).toContain('format!("{stem}.jpg")');
    // ...and the marker the reader writes, which the mirror must delete.
    expect(kotlin).toContain('"${cacheFile.nameWithoutExtension}.absent"');
    expect(rust).toContain('format!("{stem}.absent")');
  });

  it('is handed the user id by the component that knows it', () => {
    // The component names the PERSON (`subject` is its `userId`); the cache mirrors under that id.
    expect(avatarSvelte).toContain('const subject = userId;');
    expect(avatarSvelte).toContain('resolveUserAvatarDisplay(subject)');
  });
});
