// @vitest-environment happy-dom
import {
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
let android = false;
vi.mock('./appVersion', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./appVersion')>()),
  isAndroidTauriRuntime: () => android,
}));
vi.mock('$lib/reels/gallery', () => ({
  stageBlob: (...args: unknown[]) => stageBlob(...args),
  saveStagedDownload: (...args: unknown[]) => saveStagedDownload(...args),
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

describe('saveObjectUrlAs on Android: the picker first, Downloads only when it cannot open', () => {
  beforeEach(() => {
    save.mockReset();
    writeFile.mockReset();
    invoke.mockReset();
    stageBlob.mockReset();
    saveStagedDownload.mockReset();
    delete (window as TauriWindow).__TAURI_INTERNALS__;
  });
  afterEach(() => {
    android = false;
  });

  it('asks where to save and writes there, never touching Downloads (owner 2026-12-16)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2, 3]));
    save.mockResolvedValue('/x/IMG 1.jpg');

    await expect(saveObjectUrlAs('blob:x', 'IMG 1.jpg')).resolves.toBe(true);

    expect(save).toHaveBeenCalledOnce();
    expect(writeFile).toHaveBeenCalledOnce();
    expect(stageBlob).not.toHaveBeenCalled();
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

  it('hands the picker the extension filter for a blob typed with parameters', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    save.mockResolvedValue('/x/achats.csv');

    await expect(
      saveBlobAs(new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }), 'achats.csv')
    ).resolves.toBe(true);

    expect(save).toHaveBeenCalledWith(expect.objectContaining({ defaultPath: 'achats.csv' }));
  });

  it('writes into Downloads when the picker cannot open at all, with a bare type', async () => {
    android = true;
    pretendTauri(new Uint8Array([1, 2]));
    save.mockRejectedValue(new Error('no activity'));
    saveStagedDownload.mockResolvedValue({ status: 'saved', name: 'achats.csv' });

    await expect(
      saveBlobAs(new Blob(['a;b'], { type: 'text/csv;charset=utf-8' }), 'achats.csv')
    ).resolves.toBe(true);

    expect(saveStagedDownload).toHaveBeenCalledWith(expect.any(String), 'achats.csv', 'text/csv');
  });

  it('rethrows the picker failure where the device has no Downloads collection (Android 9)', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    save.mockRejectedValue(new Error('no activity'));
    saveStagedDownload.mockResolvedValue({ status: 'unsupported' });

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).rejects.toThrow('no activity');
  });

  it('is a failure, with the staged copy discarded, when the picker is down and Downloads refuses', async () => {
    android = true;
    pretendTauri(new Uint8Array([1]));
    save.mockRejectedValue(new Error('no activity'));
    saveStagedDownload.mockRejectedValue(new Error('refused'));
    invoke.mockResolvedValue(undefined);

    await expect(saveObjectUrlAs('blob:x', 'a.jpg')).rejects.toThrow('refused');

    expect(invoke).toHaveBeenCalledWith('plugin:gallery|discard_video', {
      session: expect.any(String),
    });
  });

  it('never touches Downloads off Android (iOS, desktop keep their dialog)', async () => {
    android = false;
    pretendTauri(new Uint8Array([1]));
    save.mockResolvedValue('/x/a.jpg');

    await saveObjectUrlAs('blob:x', 'a.jpg');

    expect(saveStagedDownload).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledOnce();
  });
});
