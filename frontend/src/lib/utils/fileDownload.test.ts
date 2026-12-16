// @vitest-environment happy-dom
import { holdMicrophone, resetAudioSessionForTest } from './audioSession';
import { reportCallSoundPhase, resetCallSoundGateForTest } from './callSoundGate';
import {
  downloadDecryptedFile,
  fileExtension,
  isProviderDocument,
  saveBlobAs,
  saveDialogFilters,
  saveObjectUrlAs,
} from './fileDownload';

const save = vi.fn();
const writeFile = vi.fn();
const invoke = vi.fn();
const stageBlob = vi.fn();

vi.mock('@tauri-apps/plugin-dialog', () => ({ save: (...args: unknown[]) => save(...args) }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  writeFile: (...args: unknown[]) => writeFile(...args),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
const saveStagedDownload = vi.fn();
const openDownload = vi.fn();
const showToast = vi.fn();
vi.mock('$lib/stores/toast.svelte', () => ({
  showToast: (...args: unknown[]) => showToast(...args),
}));
let android = false;
vi.mock('./appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./appVersion')>()),
  isAndroidTauriRuntime: () => android,
}));
vi.mock('$lib/reels/gallery', () => ({
  stageBlob: (...args: unknown[]) => stageBlob(...args),
  saveStagedDownload: (...args: unknown[]) => saveStagedDownload(...args),
  openDownload: (...args: unknown[]) => openDownload(...args),
}));

type TauriWindow = Window & { __TAURI_INTERNALS__?: unknown };

/** Makes `isTauriRuntime()` answer `true` for the duration of a test. */
function pretendTauri(bytes: Uint8Array) {
  (window as TauriWindow).__TAURI_INTERNALS__ = {};
  globalThis.fetch = vi.fn(async () => ({
    arrayBuffer: async () => bytes.buffer,
  })) as unknown as typeof fetch;
}

describe('saveObjectUrlAs', () => {
  beforeEach(() => {
    save.mockReset();
    writeFile.mockReset();
    invoke.mockReset();
    stageBlob.mockReset();
    delete (window as TauriWindow).__TAURI_INTERNALS__;
  });

  it('uses an anchor download in a real browser', async () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const created: HTMLAnchorElement[] = [];
    const realCreate = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const el = realCreate(tag);
      if (tag === 'a') created.push(el as HTMLAnchorElement);
      return el;
    });

    await expect(saveObjectUrlAs('blob:x', 'rapport.pdf')).resolves.toBe(true);

    expect(click).toHaveBeenCalledOnce();
    expect(created[0].download).toBe('rapport.pdf');
    vi.restoreAllMocks();
  });

  it('writes through the native save dialog on Tauri, where an anchor does nothing', async () => {
    // This is the whole point of the module: Tauri installs no download handler, so the web
    // path is silently a no-op on Android and iOS.
    const bytes = new Uint8Array([1, 2, 3, 4]);
    pretendTauri(bytes);
    save.mockResolvedValue('/var/mobile/Containers/Data/rapport.pdf');

    await expect(saveObjectUrlAs('blob:x', 'rapport.pdf')).resolves.toBe(true);

    expect(save).toHaveBeenCalledWith({
      defaultPath: 'rapport.pdf',
      filters: [{ name: 'pdf', extensions: ['pdf'] }],
    });
    expect(writeFile).toHaveBeenCalledOnce();
    const [target, written] = writeFile.mock.calls[0];
    expect(target).toBe('/var/mobile/Containers/Data/rapport.pdf');
    expect(Array.from(written as Uint8Array)).toEqual([1, 2, 3, 4]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("writes an Android document through the provider's own stream, never plugin-fs", async () => {
    // The reported defect: plugin-fs detaches the descriptor, the Downloads provider records a
    // size of 0, and the file is refused when shared from there.
    pretendTauri(new Uint8Array([1, 2, 3, 4]));
    const uri = 'content://com.android.providers.downloads.documents/document/msf%3A121';
    save.mockResolvedValue(uri);
    invoke.mockResolvedValue({ written: 4, recorded: 4 });

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(writeFile).not.toHaveBeenCalled();
    expect(stageBlob).toHaveBeenCalledOnce();
    const [session, staged] = stageBlob.mock.calls[0] as [string, Blob];
    expect(staged.size).toBe(4);
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|write_staged_document', { session, uri });
  });

  it('says it with an ERROR when the provider records fewer bytes than were written', async () => {
    // A document recorded short reads back short - or empty - when it is picked again, in
    // Canari's own composer too (P1 of 1.8.1: a log export picked in-app read 0 bytes).
    pretendTauri(new Uint8Array([1, 2, 3, 4]));
    save.mockResolvedValue('content://com.android.providers.downloads.documents/document/msf%3A9');
    invoke.mockResolvedValue({ written: 4, recorded: 0, onDisk: 0 });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(
      errorSpy.mock.calls.some((c) => String(c[0]).includes('took 4 bytes but records 0'))
    ).toBe(true);
    errorSpy.mockRestore();
  });

  it('is a warning, not an error, when the file is whole and only the provider record lags', async () => {
    // Mi 9T, 2026-12-08: 2122183 bytes written, the column asked right after the close still 0.
    pretendTauri(new Uint8Array([1, 2, 3, 4]));
    save.mockResolvedValue('content://com.android.providers.downloads.documents/document/msf%3A9');
    invoke.mockResolvedValue({ written: 4, recorded: 0, onDisk: 4 });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('holds all 4 bytes'))).toBe(true);
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('says so when the provider states no size for the document', async () => {
    pretendTauri(new Uint8Array([1, 2]));
    save.mockResolvedValue('content://com.android.providers.downloads.documents/document/msf%3A9');
    invoke.mockResolvedValue({ written: 2 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('states no size'))).toBe(true);
    warnSpy.mockRestore();
  });

  it('discards the staged copy and rejects when staging fails', async () => {
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue('content://com.android.externalstorage.documents/document/x');
    stageBlob.mockRejectedValue(new Error('disk full'));
    invoke.mockResolvedValue(undefined);

    await expect(saveObjectUrlAs('blob:x', 'a.txt')).rejects.toThrow('disk full');

    expect(invoke).toHaveBeenCalledWith('plugin:gallery|discard_video', {
      session: expect.any(String),
    });
    expect(invoke).not.toHaveBeenCalledWith(
      'plugin:gallery|write_staged_document',
      expect.anything()
    );
  });

  it('discards the staged copy and rejects when the document write is refused', async () => {
    // A rejection before the command runs (IPC, permission) leaves the staged copy behind.
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue('content://com.android.externalstorage.documents/document/x');
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'plugin:gallery|write_staged_document') throw new Error('not allowed');
      return undefined;
    });

    await expect(saveObjectUrlAs('blob:x', 'a.txt')).rejects.toThrow('not allowed');

    const [session] = stageBlob.mock.calls[0] as [string, Blob];
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|discard_video', { session });
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('writes nothing when the user cancels the dialog', async () => {
    pretendTauri(new Uint8Array([9]));
    save.mockResolvedValue(null);

    await expect(saveObjectUrlAs('blob:x', 'rapport.pdf')).resolves.toBe(false);
    expect(writeFile).not.toHaveBeenCalled();
  });
});

describe('isProviderDocument', () => {
  it('tells an Android document from a path', () => {
    expect(isProviderDocument('content://com.android.providers.downloads.documents/x')).toBe(true);
    expect(isProviderDocument('/var/mobile/Containers/Data/a.txt')).toBe(false);
    expect(isProviderDocument('/home/a/Downloads/a.txt')).toBe(false);
    expect(isProviderDocument('file:///tmp/a.txt')).toBe(false);
  });
});

describe('fileExtension / saveDialogFilters', () => {
  // The reported file: its second save came out as "... .mp3 (1)" because the dialog carried no
  // type matching the extension.
  const hymne = 'Hymne \u00e0 la Nouvelle \u00c9cole.mp3';

  it('reads the extension of the reported file', () => {
    expect(fileExtension(hymne)).toBe('mp3');
    expect(saveDialogFilters(hymne)).toEqual([{ name: 'mp3', extensions: ['mp3'] }]);
  });

  it('sends the log file the text type: txt is the filter the dialog resolves to text/plain', () => {
    expect(saveDialogFilters('canari-log-1.6.6-20261107-1200.txt')).toEqual([
      { name: 'txt', extensions: ['txt'] },
    ]);
  });

  it('takes the last extension of a multi-dot name, an existing counter included', () => {
    expect(fileExtension('a.tar.gz')).toBe('gz');
    expect(fileExtension('photo (1).jpg')).toBe('jpg');
  });

  it('gives no filter to a name without an extension', () => {
    for (const name of ['Makefile', '.bashrc', 'name.', '']) {
      expect(fileExtension(name)).toBeNull();
      expect(saveDialogFilters(name)).toEqual([]);
    }
  });
});

describe('saveObjectUrlAs on Android: the picker, except while the microphone is in use', () => {
  beforeEach(() => {
    save.mockReset();
    writeFile.mockReset();
    invoke.mockReset();
    stageBlob.mockReset();
    saveStagedDownload.mockReset();
    resetAudioSessionForTest();
    resetCallSoundGateForTest();
    delete (window as TauriWindow).__TAURI_INTERNALS__;
  });
  afterEach(() => {
    android = false;
    resetAudioSessionForTest();
    resetCallSoundGateForTest();
  });

  it('asks where to save and writes there when nothing holds the microphone', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2, 3]));
    save.mockResolvedValue('/x/IMG 1.jpg');

    await expect(saveObjectUrlAs('blob:x', 'IMG 1.jpg')).resolves.toBe(true);

    expect(save).toHaveBeenCalledOnce();
    expect(writeFile).toHaveBeenCalledOnce();
    expect(saveStagedDownload).not.toHaveBeenCalled();
  });

  it('a cancelled picker is a cancelled download: nothing lands in Downloads', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue(null);

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).resolves.toBe(false);

    expect(saveStagedDownload).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('a picker that fails to open is an error, never a switch to Downloads', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    save.mockRejectedValue(new Error('no activity'));

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).rejects.toThrow('no activity');

    expect(saveStagedDownload).not.toHaveBeenCalled();
  });

  it('hands the picker the extension filter for a blob typed with parameters', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    save.mockResolvedValue('/x/achats.csv');

    await expect(
      saveBlobAs(new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }), 'achats.csv')
    ).resolves.toBe(true);

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'achats.csv' }));
  });

  it('writes into Downloads, no picker, while a recording holds the microphone', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'achats.csv' });
    const release = holdMicrophone('voice-note');

    await expect(
      saveBlobAs(new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }), 'achats.csv')
    ).resolves.toBe(true);

    expect(save).not.toHaveBeenCalled();
    expect(saveStagedDownload).toHaveBeenCalledWith(expect.any(String), 'achats.csv', 'text/csv');
    release('test done');
  });

  it('writes into Downloads, no picker, during a call', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'a.jpg' });
    reportCallSoundPhase('svc', 'incall');

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).resolves.toBe(true);

    expect(save).not.toHaveBeenCalled();
    expect(saveStagedDownload).toHaveBeenCalledOnce();
  });

  it('is back to the picker once the recording is released', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue('/x/a.jpg');
    holdMicrophone('voice-note')('stopped');

    await saveObjectUrlAs('blob:x', 'a.jpg');

    expect(save).toHaveBeenCalledOnce();
    expect(saveStagedDownload).not.toHaveBeenCalled();
  });

  it('uses the picker while capturing where Downloads does not exist (Android 9)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });
    save.mockResolvedValue('/x/a.jpg');
    reportCallSoundPhase('svc', 'calling');

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).resolves.toBe(true);

    expect(save).toHaveBeenCalledOnce();
  });

  it('is a failure, with the staged copy discarded, when Downloads refuses during a call', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockRejectedValue(new Error('refused'));
    invoke.mockResolvedValue(undefined);
    reportCallSoundPhase('svc', 'incall');

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).rejects.toThrow('refused');

    expect(save).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|discard_video', {
      session: expect.any(String),
    });
  });

  it('never touches Downloads off Android, even during a call (iOS, desktop keep their dialog)', async () => {
    android = false;
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue('/x/a.jpg');
    reportCallSoundPhase('svc', 'incall');

    await saveObjectUrlAs('blob:x', 'a.jpg');

    expect(saveStagedDownload).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
  });
});

describe('downloadDecryptedFile: the Downloads notice carries an Open action', () => {
  beforeEach(() => {
    save.mockReset();
    invoke.mockReset();
    stageBlob.mockReset();
    saveStagedDownload.mockReset();
    openDownload.mockReset();
    showToast.mockReset();
    resetAudioSessionForTest();
    resetCallSoundGateForTest();
    delete (window as TauriWindow).__TAURI_INTERNALS__;
  });
  afterEach(() => {
    android = false;
    resetCallSoundGateForTest();
  });

  it('offers Open on the row Downloads published, and runs it on a tap', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({
      status: 'saved',
      name: 'rapport.pdf',
      uri: 'content://downloads/7',
    });
    reportCallSoundPhase('svc', 'incall');

    await downloadDecryptedFile('blob:x', 'rapport.pdf');

    const options = showToast.mock.calls[0][2] as { action: { run: () => void } };
    options.action.run();
    await vi.waitFor(() => expect(openDownload).toHaveBeenCalledWith('content://downloads/7'));
  });

  it('says so when no app can open the file', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'a.bin', uri: 'content://d/1' });
    openDownload.mockRejectedValue(new Error('no handler'));
    reportCallSoundPhase('svc', 'incall');

    await downloadDecryptedFile('blob:x', 'a.bin');
    (showToast.mock.calls[0][2] as { action: { run: () => void } }).action.run();

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(showToast.mock.calls[1][1]).toBe('error');
  });

  it('offers no Open after a picked save (no row to open)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue('/x/a.jpg');

    await downloadDecryptedFile('blob:x', 'a.jpg');

    expect(showToast.mock.calls[0][2]).toEqual({});
  });
});
