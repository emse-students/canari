// @vitest-environment happy-dom
import { holdMicrophone, resetAudioSessionForTest, captureUserMedia } from './audioSession';
import { reportCallSoundPhase, resetCallSoundGateForTest } from './callSoundGate';
import {
  downloadDecryptedFile,
  fileExtension,
  saveBlobAs,
  saveDialogFilters,
  saveObjectUrlAs,
} from './fileDownload';

const save = vi.fn();
const writeFile = vi.fn();
const invoke = vi.fn();
const stageBlob = vi.fn();
const saveStagedDocumentAs = vi.fn();
const takeSaveOutcome = vi.fn();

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
  saveStagedDocumentAs: (...args: unknown[]) => saveStagedDocumentAs(...args),
  openDownload: (...args: unknown[]) => openDownload(...args),
  takeSaveOutcome: (...args: unknown[]) => takeSaveOutcome(...args),
}));

// The claim after a live answer finds the outcome still recorded (this page tells it), unless a test
// says another reader took it first.
beforeEach(() => {
  takeSaveOutcome.mockReset();
  takeSaveOutcome.mockResolvedValue({ status: 'saved' });
});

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
    android = false;
    saveStagedDocumentAs.mockReset();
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

  it("saves on Android through the native picker (the provider's own stream), never plugin-dialog or plugin-fs", async () => {
    // The reported defects: plugin-fs detaches the descriptor (the Downloads provider records 0), and
    // plugin-dialog's result lives in memory only, so a process killed behind the picker left an
    // EMPTY file and no word. The native save owns the picker, the pending copy and the result.
    android = true;
    pretendTauri(new Uint8Array([1, 2, 3, 4]));
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'canari-log.txt',
      written: 4,
      recorded: 4,
    });

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(save).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(stageBlob).toHaveBeenCalledOnce();
    const [session, staged] = stageBlob.mock.calls[0] as [string, Blob];
    expect(staged.size).toBe(4);
    expect(saveStagedDocumentAs).toHaveBeenCalledWith(
      session,
      'canari-log.txt',
      'application/octet-stream'
    );
  });

  it('says it with an ERROR when the provider records fewer bytes than were written', async () => {
    // A document recorded short reads back short - or empty - when it is picked again, in
    // Canari's own composer too (P1 of 1.8.1: a log export picked in-app read 0 bytes).
    android = true;
    pretendTauri(new Uint8Array([1, 2, 3, 4]));
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'a.txt',
      written: 4,
      recorded: 0,
      onDisk: 0,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(
      errorSpy.mock.calls.some((c) => String(c[0]).includes('took 4 bytes but records 0'))
    ).toBe(true);
    errorSpy.mockRestore();
  });

  it('is a warning, not an error, when the file is whole and only the provider record lags', async () => {
    // Mi 9T, 2026-12-08: 2122183 bytes written, the column asked right after the close still 0.
    android = true;
    pretendTauri(new Uint8Array([1, 2, 3, 4]));
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'a.txt',
      written: 4,
      recorded: 0,
      onDisk: 4,
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(errorSpy).not.toHaveBeenCalled();
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('holds all 4 bytes'))).toBe(true);
    errorSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('says so when the provider states no size for the document', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    saveStagedDocumentAs.mockResolvedValue({ status: 'saved', name: 'a.txt', written: 2 });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(saveObjectUrlAs('blob:x', 'canari-log.txt')).resolves.toBe(true);

    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes('states no size'))).toBe(true);
    warnSpy.mockRestore();
  });

  it('discards the staged copy and rejects when staging fails', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    stageBlob.mockRejectedValue(new Error('disk full'));
    invoke.mockResolvedValue(undefined);

    await expect(saveObjectUrlAs('blob:x', 'a.txt')).rejects.toThrow('disk full');

    expect(invoke).toHaveBeenCalledWith('plugin:gallery|discard_video', {
      session: expect.any(String),
    });
    expect(saveStagedDocumentAs).not.toHaveBeenCalled();
  });

  it('discards the staged copy and rejects when the native save is refused', async () => {
    // A rejection before the command runs (IPC, permission) leaves the staged copy behind; one
    // after it (a failed copy, the empty document deleted natively) is never a silent success.
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDocumentAs.mockRejectedValue(new Error('not allowed'));
    invoke.mockResolvedValue(undefined);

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
    saveStagedDocumentAs.mockReset();
    showToast.mockReset();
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
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'IMG 1.jpg',
      written: 3,
      recorded: 3,
    });

    await expect(saveObjectUrlAs('blob:x', 'IMG 1.jpg')).resolves.toBe(true);

    expect(saveStagedDocumentAs).toHaveBeenCalledOnce();
    expect(save).not.toHaveBeenCalled();
    expect(saveStagedDownload).not.toHaveBeenCalled();
  });

  it('a cancelled picker is a cancelled download: nothing lands in Downloads', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDocumentAs.mockResolvedValue({ status: 'cancelled' });

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).resolves.toBe(false);

    expect(saveStagedDownload).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('a picker that fails to open is an error, never a switch to Downloads', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDocumentAs.mockRejectedValue(new Error('no activity'));
    invoke.mockResolvedValue(undefined);

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).rejects.toThrow('no activity');

    expect(saveStagedDownload).not.toHaveBeenCalled();
  });

  it('hands the picker the bare type of a blob typed with parameters', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'achats.csv',
      written: 3,
      recorded: 3,
    });

    await expect(
      saveBlobAs(new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }), 'achats.csv')
    ).resolves.toBe(true);

    expect(saveStagedDocumentAs).toHaveBeenCalledWith(expect.any(String), 'achats.csv', 'text/csv');
  });

  it('writes into Downloads, no picker, while a recording holds the microphone', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'achats.csv' });
    const release = holdMicrophone('voice-note');

    await expect(
      saveBlobAs(new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }), 'achats.csv')
    ).resolves.toBe(true);

    expect(saveStagedDocumentAs).not.toHaveBeenCalled();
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
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'a.jpg',
      written: 1,
      recorded: 1,
    });
    holdMicrophone('voice-note')('stopped');

    await saveObjectUrlAs('blob:x', 'a.jpg');

    expect(saveStagedDocumentAs).toHaveBeenCalledOnce();
    expect(saveStagedDownload).not.toHaveBeenCalled();
  });

  it('says the file waits for the call to end where Downloads does not exist (Android 9), then opens the picker on the call end', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'a.jpg',
      written: 1,
      recorded: 1,
    });
    reportCallSoundPhase('svc', 'calling');

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).resolves.toBe(false);

    // Told at once, and NO picker while the call runs.
    expect(showToast).toHaveBeenCalledWith(
      "Le fichier sera enregistr\u00e9 d\u00e8s que l'appel, l'enregistrement ou la cam\u00e9ra en cours sera termin\u00e9.",
      'info'
    );
    expect(saveStagedDocumentAs).not.toHaveBeenCalled();
    expect(save).not.toHaveBeenCalled();

    // The call's END (an event, not a clock) opens the picker and the save reports itself.
    reportCallSoundPhase('svc', 'ended');
    await vi.waitFor(() => expect(saveStagedDocumentAs).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(showToast.mock.calls[1][1]).toBe('info');
  });

  it('keeps waiting while another capture still holds the microphone after the call ended (Android 9)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'a.jpg',
      written: 1,
      recorded: 1,
    });
    reportCallSoundPhase('svc', 'incall');
    const release = holdMicrophone('voice-note');

    await saveObjectUrlAs('blob:x', 'a.jpg');
    reportCallSoundPhase('svc', 'ended');
    await Promise.resolve();
    await Promise.resolve();
    expect(saveStagedDocumentAs).not.toHaveBeenCalled();

    release('done');
    await vi.waitFor(() => expect(saveStagedDocumentAs).toHaveBeenCalledOnce());
  });

  it('reports a deferred save that fails, never silently', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });
    saveStagedDocumentAs.mockRejectedValue(new Error('copy failed'));
    invoke.mockResolvedValue(undefined);
    reportCallSoundPhase('svc', 'incall');

    await saveObjectUrlAs('blob:x', 'a.jpg');
    reportCallSoundPhase('svc', 'ended');

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(showToast.mock.calls[1][1]).toBe('error');
  });

  it('a camera-only capture also keeps the picker away (Downloads, no picker)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'a.jpg' });
    const track = Object.assign(new EventTarget(), { kind: 'video', stop() {} });
    const devices = {
      getUserMedia: vi.fn(async () => ({ getTracks: () => [track], getAudioTracks: () => [] })),
    } as unknown as MediaDevices;
    await captureUserMedia(devices, { video: true }, 'camera-only');

    await saveObjectUrlAs('blob:x', 'a.jpg');

    expect(saveStagedDocumentAs).not.toHaveBeenCalled();
    expect(saveStagedDownload).toHaveBeenCalledOnce();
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
    expect(saveStagedDocumentAs).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
  });
});

describe('downloadDecryptedFile: the Downloads notice carries an Open action', () => {
  beforeEach(() => {
    saveStagedDocumentAs.mockReset();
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

  it('says the native refusal is not "no app can open it"', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'a.bin', uri: 'content://d/1' });
    openDownload.mockRejectedValue(Object.assign(new Error('refused'), { fault: 'refused' }));
    reportCallSoundPhase('svc', 'incall');

    await downloadDecryptedFile('blob:x', 'a.bin');
    (showToast.mock.calls[0][2] as { action: { run: () => void } }).action.run();

    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    expect(showToast.mock.calls[1][0]).toBe(
      'Ce fichier ne peut pas \u00eatre ouvert depuis Canari.'
    );
  });

  it('offers no Open after a picked save (no row to open)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    saveStagedDocumentAs.mockResolvedValue({
      status: 'saved',
      name: 'a.jpg',
      written: 1,
      recorded: 1,
    });

    await downloadDecryptedFile('blob:x', 'a.jpg');

    expect(showToast.mock.calls[0][2]).toEqual({});
  });
});

describe('saves one at a time, and each save is told once', () => {
  beforeEach(() => {
    android = true;
    saveStagedDocumentAs.mockReset();
    showToast.mockReset();
    invoke.mockReset();
    stageBlob.mockReset();
    saveStagedDownload.mockReset();
    resetAudioSessionForTest();
    resetCallSoundGateForTest();
    pretendTauri(new Uint8Array([1]));
  });
  afterEach(() => {
    android = false;
    vi.restoreAllMocks();
    delete (window as TauriWindow).__TAURI_INTERNALS__;
  });

  const saved = (name: string) => ({ status: 'saved', name, written: 1, recorded: 1 });

  it('starts the second save only when the first has ended, never two pickers at once', async () => {
    let endFirst: (v: unknown) => void = () => {};
    saveStagedDocumentAs.mockImplementationOnce(
      () => new Promise((resolve) => (endFirst = resolve))
    );
    saveStagedDocumentAs.mockResolvedValueOnce(saved('b.txt'));

    const first = saveBlobAs(new Blob(['AAAA']), 'a.txt');
    const second = saveBlobAs(new Blob(['BBBB']), 'b.txt');
    await vi.waitFor(() => expect(saveStagedDocumentAs).toHaveBeenCalledOnce());
    for (let i = 0; i < 20; i++) await Promise.resolve();
    // The second is not even staged: its bytes would be parked beside the first's.
    expect(stageBlob).toHaveBeenCalledOnce();
    expect(saveStagedDocumentAs).toHaveBeenCalledOnce();

    endFirst(saved('a.txt'));
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(saveStagedDocumentAs.mock.calls.map((c) => c[1])).toEqual(['a.txt', 'b.txt']);
    // Two different saves, two different ids.
    expect(saveStagedDocumentAs.mock.calls[0][0]).not.toBe(saveStagedDocumentAs.mock.calls[1][0]);
  });

  it('a failed first save does not stop the queue', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockResolvedValue(undefined);
    saveStagedDocumentAs.mockRejectedValueOnce(new Error('no activity'));
    saveStagedDocumentAs.mockResolvedValueOnce(saved('b.txt'));

    const first = saveBlobAs(new Blob(['A']), 'a.txt');
    const second = saveBlobAs(new Blob(['B']), 'b.txt');

    await expect(first).rejects.toThrow('no activity');
    await expect(second).resolves.toBe(true);
  });

  it('two saves deferred by one call are each offered, in order, one after the other', async () => {
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });
    let endFirst: (v: unknown) => void = () => {};
    saveStagedDocumentAs.mockImplementationOnce(
      () => new Promise((resolve) => (endFirst = resolve))
    );
    saveStagedDocumentAs.mockResolvedValueOnce(saved('b.txt'));
    reportCallSoundPhase('svc', 'incall');

    await saveBlobAs(new Blob(['A']), 'a.txt');
    await saveBlobAs(new Blob(['B']), 'b.txt');
    reportCallSoundPhase('svc', 'ended');

    await vi.waitFor(() => expect(saveStagedDocumentAs).toHaveBeenCalledOnce());
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(saveStagedDocumentAs).toHaveBeenCalledOnce();
    endFirst(saved('a.txt'));
    await vi.waitFor(() => expect(saveStagedDocumentAs).toHaveBeenCalledTimes(2));
    expect(saveStagedDocumentAs.mock.calls.map((c) => c[1])).toEqual(['a.txt', 'b.txt']);
  });

  it('logs a deferred save dropped because the page closed, and stops listening once it ran', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });
    saveStagedDocumentAs.mockResolvedValue(saved('a.txt'));
    reportCallSoundPhase('svc', 'incall');
    await saveBlobAs(new Blob(['A']), 'a.txt');

    window.dispatchEvent(new Event('pagehide'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('a deferred save was dropped'));

    warn.mockClear();
    reportCallSoundPhase('svc', 'ended');
    await vi.waitFor(() => expect(saveStagedDocumentAs).toHaveBeenCalledOnce());
    await vi.waitFor(() => expect(showToast).toHaveBeenCalledTimes(2));
    window.dispatchEvent(new Event('pagehide'));
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining('a deferred save was dropped'));
  });

  it('says a save once: when the outcome reader already told it, this page stays silent', async () => {
    saveStagedDocumentAs.mockResolvedValue(saved('a.txt'));
    takeSaveOutcome.mockResolvedValue({ status: 'none' });

    await downloadDecryptedFile(new Blob(['A']), 'a.txt');

    const [session] = saveStagedDocumentAs.mock.calls[0] as [string];
    expect(takeSaveOutcome).toHaveBeenCalledWith(session);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('says a failed copy once, and not at all when the outcome reader already told it', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saveStagedDocumentAs.mockResolvedValue({ status: 'failed' });
    await downloadDecryptedFile(new Blob(['A']), 'a.txt');
    expect(showToast).toHaveBeenCalledOnce();
    expect(showToast.mock.calls[0][1]).toBe('error');

    showToast.mockClear();
    takeSaveOutcome.mockResolvedValue({ status: 'none' });
    await downloadDecryptedFile(new Blob(['A']), 'a.txt');
    expect(showToast).not.toHaveBeenCalled();
  });

  it('tells the member the old content is gone when an overwrite failed halfway', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saveStagedDocumentAs.mockResolvedValue({ status: 'overwrite_lost' });

    await downloadDecryptedFile(new Blob(['A']), 'a.txt');

    expect(showToast).toHaveBeenCalledOnce();
    expect(showToast.mock.calls[0][0]).toContain('ancien contenu');
    expect(showToast.mock.calls[0][1]).toBe('error');
  });

  it('a busy refusal is an error, the staged copy is discarded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    invoke.mockResolvedValue(undefined);
    saveStagedDocumentAs.mockResolvedValue({ status: 'busy' });

    await downloadDecryptedFile(new Blob(['A']), 'a.txt');

    const [session] = stageBlob.mock.calls[0] as [string];
    expect(invoke).toHaveBeenCalledWith('plugin:gallery|discard_video', { session });
    expect(showToast.mock.calls[0][1]).toBe('error');
  });

  it('a claim that cannot be made is logged and the save is told anyway', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    saveStagedDocumentAs.mockResolvedValue(saved('a.txt'));
    takeSaveOutcome.mockRejectedValue(new Error('ipc'));

    await downloadDecryptedFile(new Blob(['A']), 'a.txt');

    expect(showToast).toHaveBeenCalledOnce();
  });
});
