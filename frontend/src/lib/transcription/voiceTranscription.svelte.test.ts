import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TranscriptionKitError, type KitStatus } from './assetStore';
import { AudioDecodeError } from './audioSamples';
import { NativeSpeechError } from './nativeSpeech';
import { TranscribeRunError } from './transcriber';
import {
  classify,
  failureMessage,
  VoiceTranscription,
  type TranscriptionDeps,
} from './voiceTranscription.svelte';

const NOTE = { conversationId: 'c1', messageId: 'm1' };
const READY: KitStatus = { ready: true, missing: [], missingBytes: 0, storedBytes: 36_000_000 };
const MISSING: KitStatus = {
  ready: false,
  missing: [{ path: 'a', bytes: 5_000_000, sha256: 'x' }],
  missingBytes: 5_000_000,
  storedBytes: 0,
};

function makeDeps(over: Partial<TranscriptionDeps> = {}) {
  const log = {
    partials: [] as string[],
    consent: [] as string[],
    downloads: 0,
    remembered: [] as [unknown, string][],
  };
  const deps: TranscriptionDeps = {
    kitStatus: async () => READY,
    downloadKit: async ({ onProgress }) => {
      log.downloads++;
      onProgress({ loadedBytes: 2_500_000, totalBytes: 5_000_000 });
    },
    removeKit: async () => undefined,
    readNote: async () => new ArrayBuffer(4),
    decode: async () => new Float32Array(16) as Float32Array<ArrayBuffer>,
    transcribe: async (_s, _l, { onStage, onProgress, onPartial }) => {
      onStage('loading');
      onStage('transcribing');
      onProgress(1, 2);
      onPartial('bonjour');
      log.partials.push('bonjour');
      return 'bonjour a tous';
    },
    memoryAllows: () => true,
    askConsent: async (size) => {
      log.consent.push(size);
      return true;
    },
    recall: async () => null,
    remember: async (note, text) => {
      log.remembered.push([note, text]);
    },
    language: () => 'fr',
    ...over,
  };
  return { deps, log };
}

beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('VoiceTranscription', () => {
  it('shows a stored transcript without any work', async () => {
    const { deps } = makeDeps({ recall: async () => 'deja la' });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.load();
    expect(flow.phase).toBe('done');
    expect(flow.text).toBe('deja la');
    expect(flow.kitOnDevice).toBe(true);
  });

  it('asks nothing when the model is already on the device, and keeps the text under the note id', async () => {
    const { deps, log } = makeDeps();
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(log.consent).toEqual([]);
    expect(flow.phase).toBe('done');
    expect(flow.text).toBe('bonjour a tous');
    expect(log.remembered).toEqual([[NOTE, 'bonjour a tous']]);
  });

  it('tells the model the chosen language for a redo, and replaces the stored text', async () => {
    const heard: string[] = [];
    const { deps, log } = makeDeps({
      recall: async () => 'hello everyone',
      transcribe: async (_s, language) => {
        heard.push(language);
        return language === 'en' ? 'hello everyone' : 'bonjour a tous';
      },
    });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.load();
    expect(flow.otherLanguage).toBe('en');
    await flow.start();
    await flow.start(flow.otherLanguage);
    expect(heard).toEqual(['fr', 'en']);
    expect(log.remembered.at(-1)).toEqual([NOTE, 'hello everyone']);
  });

  it('keeps the stored text when a redo is cancelled', async () => {
    let flowRef: VoiceTranscription | null = null;
    const { deps } = makeDeps({
      recall: async () => 'deja la',
      transcribe: async () => {
        flowRef!.cancel();
        throw new TranscribeRunError('aborted', 'cancelled');
      },
    });
    const flow = new VoiceTranscription(NOTE, deps);
    flowRef = flow;
    await flow.load();
    await flow.start('en');
    expect(flow.phase).toBe('done');
    expect(flow.text).toBe('deja la');
  });

  it('refuses a device that reports too little memory before asking or downloading anything', async () => {
    const { deps, log } = makeDeps({ kitStatus: async () => MISSING, memoryAllows: () => false });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(flow.phase).toBe('failed');
    expect(flow.failure).toBe('memory');
    expect(log.consent).toEqual([]);
    expect(log.downloads).toBe(0);
    expect(failureMessage('memory')).not.toBe(failureMessage('runtime'));
  });

  it('draws the text of the finished chunks while the run goes on, and clears it at the end', async () => {
    let seen = '';
    let flowRef: VoiceTranscription | null = null;
    const { deps } = makeDeps({
      transcribe: async (_s, _l, { onPartial }) => {
        onPartial('bonjour');
        seen = flowRef!.partial;
        return 'bonjour a tous';
      },
    });
    const flow = new VoiceTranscription(NOTE, deps);
    flowRef = flow;
    await flow.start();
    expect(seen).toBe('bonjour');
    expect(flow.partial).toBe('');
    expect(flow.text).toBe('bonjour a tous');
  });

  it('names the size still to fetch in the consent and downloads only after a yes', async () => {
    const { deps, log } = makeDeps({ kitStatus: async () => MISSING });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(log.consent).toHaveLength(1);
    expect(log.consent[0]).toMatch(/4[.,]\d+|5/);
    expect(log.downloads).toBe(1);
    expect(flow.phase).toBe('done');
  });

  it('asks the status and downloads for the language of the run, and a second language asks again with its own size', async () => {
    const asked: string[] = [];
    const downloaded: string[] = [];
    const SECOND_PACK: KitStatus = {
      ready: false,
      missing: [{ path: 'tinyasr/en-es-it-pt.tzf.gz', bytes: 32_201_841, sha256: 'x' }],
      missingBytes: 32_201_841,
      storedBytes: 36_000_000,
    };
    const { deps, log } = makeDeps({
      kitStatus: async (language) => {
        asked.push(language);
        return language === 'en' ? SECOND_PACK : READY;
      },
      downloadKit: async ({ language }) => {
        downloaded.push(language);
      },
    });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(log.consent).toHaveLength(0);
    expect(asked).toEqual(['fr']);
    await flow.start('en');
    expect(asked).toContain('en');
    expect(log.consent).toHaveLength(1);
    expect(log.consent[0]).toMatch(/3[01][.,]\d+/);
    expect(downloaded).toEqual(['en']);
    expect(flow.phase).toBe('done');
  });

  it('downloads nothing and transcribes nothing after a no', async () => {
    const transcribe = vi.fn();
    const { deps, log } = makeDeps({
      kitStatus: async () => MISSING,
      askConsent: async () => false,
      transcribe,
    });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(log.downloads).toBe(0);
    expect(transcribe).not.toHaveBeenCalled();
    expect(flow.phase).toBe('idle');
    expect(flow.failure).toBeNull();
  });

  it('a cancel during the download ends idle, not failed', async () => {
    let flow!: VoiceTranscription;
    const { deps } = makeDeps({
      kitStatus: async () => MISSING,
      downloadKit: async ({ signal }) => {
        flow.cancel();
        expect(signal.aborted).toBe(true);
        throw new TranscriptionKitError('aborted', 'a', 'aborted');
      },
    });
    flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(flow.phase).toBe('idle');
    expect(flow.failure).toBeNull();
  });

  it('a cancel during the transcription goes back to the stored text when there is one', async () => {
    let flow!: VoiceTranscription;
    const { deps } = makeDeps({
      recall: async () => 'avant',
      transcribe: async (_s, _l, { signal }) => {
        flow.cancel();
        expect(signal.aborted).toBe(true);
        throw new TranscribeRunError('aborted', 'cancelled');
      },
    });
    flow = new VoiceTranscription(NOTE, deps);
    await flow.load();
    await flow.start();
    expect(flow.phase).toBe('done');
    expect(flow.text).toBe('avant');
  });

  it('types each failure and offers a sentence for it', async () => {
    const cases: [Partial<TranscriptionDeps>, string][] = [
      [
        {
          kitStatus: async () => MISSING,
          downloadKit: async () => {
            throw new TranscriptionKitError('not-found', 'a', '404');
          },
        },
        'not-found',
      ],
      [
        {
          decode: async () => {
            throw new AudioDecodeError('webm');
          },
        },
        'decode',
      ],
      [
        {
          transcribe: async () => {
            throw new TranscribeRunError('empty', 'no text');
          },
        },
        'empty',
      ],
      [
        {
          transcribe: async () => {
            throw new Error('something unforeseen');
          },
        },
        'runtime',
      ],
    ];
    for (const [over, expected] of cases) {
      const flow = new VoiceTranscription(NOTE, makeDeps(over).deps);
      await flow.start();
      expect(flow.phase, expected).toBe('failed');
      expect(flow.failure).toBe(expected);
      expect(failureMessage(flow.failure!).length).toBeGreaterThan(5);
    }
  });

  it('collapses a looping model output before it is shown and kept', async () => {
    const { deps, log } = makeDeps({
      transcribe: async () => 'salut ' + 'tu te remetras '.repeat(20) + 'fin',
    });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(flow.text).toBe('salut tu te remetras fin');
    expect(log.remembered[0][1]).toBe('salut tu te remetras fin');
  });

  it('ignores a second start while one runs', async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const transcribe = vi.fn(async () => {
      await gate;
      return 'ok';
    });
    const { deps } = makeDeps({ transcribe });
    const flow = new VoiceTranscription(NOTE, deps);
    const first = flow.start();
    await vi.waitFor(() => expect(flow.busy).toBe(true));
    await flow.start();
    release();
    await first;
    expect(transcribe).toHaveBeenCalledTimes(1);
  });

  it('hides and shows the text without deleting it, and removes the model on request', async () => {
    const remove = vi.fn(async () => undefined);
    const flow = new VoiceTranscription(NOTE, makeDeps({ removeKit: remove }).deps);
    await flow.start();
    flow.toggleShown();
    expect(flow.shown).toBe(false);
    expect(flow.text).toBe('bonjour a tous');
    await flow.removeModel();
    expect(remove).toHaveBeenCalled();
    expect(flow.kitOnDevice).toBe(false);
  });
});

describe('classify', () => {
  it('reads the type, never a message', () => {
    expect(classify(new TranscriptionKitError('integrity', 'a', 'whatever'))).toBe('integrity');
    expect(classify(new AudioDecodeError('x'))).toBe('decode');
    expect(classify(new TranscribeRunError('kit-missing', 'x'))).toBe('kit-missing');
    expect(classify(new Error('integrity'))).toBe('runtime');
  });

  it('types each refusal of the system recogniser, and shares the sentences that mean the same', () => {
    expect(classify(new NativeSpeechError('language-pack-missing', 'x'))).toBe(
      'language-pack-missing'
    );
    expect(classify(new NativeSpeechError('permission-denied', 'x'))).toBe('permission-denied');
    expect(classify(new NativeSpeechError('os-too-old', 'x'))).toBe('os-too-old');
    expect(classify(new NativeSpeechError('no-speech', 'x'))).toBe('empty');
    expect(classify(new NativeSpeechError('failed', 'x'))).toBe('runtime');
  });

  it('gives every native refusal its own sentence, none of them the generic one', () => {
    const generic = failureMessage('runtime');
    for (const fault of ['language-pack-missing', 'permission-denied', 'os-too-old'] as const) {
      expect(failureMessage(fault).length).toBeGreaterThan(20);
      expect(failureMessage(fault)).not.toBe(generic);
    }
  });
});

describe('an engine that keeps no model (the system recogniser)', () => {
  it('never offers to remove a model, before or after a run', async () => {
    const flow = new VoiceTranscription(NOTE, makeDeps({ managesModel: false }).deps);
    await flow.load();
    expect(flow.kitOnDevice).toBe(false);
    await flow.start();
    expect(flow.phase).toBe('done');
    expect(flow.kitOnDevice).toBe(false);
  });

  it('ends in the typed refusal when the platform declines, with no retry on another engine', async () => {
    const transcribe = vi.fn(async () => {
      throw new NativeSpeechError('language-pack-missing', 'x');
    });
    const flow = new VoiceTranscription(NOTE, makeDeps({ managesModel: false, transcribe }).deps);
    await flow.start();
    expect(flow.phase).toBe('failed');
    expect(flow.failure).toBe('language-pack-missing');
    expect(transcribe).toHaveBeenCalledTimes(1);
  });
});

describe('an engine whose model depends on the phone (managesModel asked asynchronously)', () => {
  it('offers the removal after a download when the phone says it keeps a model', async () => {
    const managesModel = vi.fn(async () => true);
    const status = vi
      .fn<TranscriptionDeps['kitStatus']>()
      .mockResolvedValueOnce(MISSING)
      .mockResolvedValue(READY);
    const { deps, log } = makeDeps({ managesModel, kitStatus: status });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.start();
    expect(log.downloads).toBe(1);
    expect(flow.phase).toBe('done');
    expect(flow.kitOnDevice).toBe(true);
    expect(flow.storedBytes).toBe(READY.storedBytes);
    expect(managesModel).toHaveBeenCalled();
  });

  it('offers nothing when the phone says it keeps no model', async () => {
    const { deps } = makeDeps({ managesModel: async () => false });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.load();
    expect(flow.kitOnDevice).toBe(false);
    await flow.start();
    expect(flow.kitOnDevice).toBe(false);
  });

  it('reads the stored size at load when the phone keeps a model', async () => {
    const { deps } = makeDeps({ managesModel: async () => true });
    const flow = new VoiceTranscription(NOTE, deps);
    await flow.load();
    expect(flow.kitOnDevice).toBe(true);
    expect(flow.storedBytes).toBe(READY.storedBytes);
  });
});
