// @vitest-environment happy-dom
/**
 * A post's attached forms are each read ONCE, and drawn ONCE, whatever re-runs the card.
 *
 * Production, client 1.2.9, 2026-10-18: `/posts?feed=followed` fell into the page error boundary on
 * `each_key_duplicate`. A post carried two forms; the card's loader skipped a form only once its
 * answer was IN the list, so every re-run while an answer was in flight - the other form's answer
 * landing, or the card being handed the server's copy of the post - asked again and appended again.
 * The console showed each form's `GET /api/forms/<id>` and `/check` twice, then the crash.
 */
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { SessionExpiredError } from '$lib/stores/auth';
import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  attachedFormSources,
  attachedFormsLoader,
  resetUnreadableFormWarningsForTest,
  type AttachedFormReads,
  type AttachedFormSource,
} from './attachedForms.svelte';

/** A promise the test settles by hand, so the order of the answers is the test's, not a clock's. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/**
 * Lets every settled promise run its callbacks, then flushes the effects they scheduled. A macrotask
 * turn drains the whole microtask queue, however deep the chain - an ORDER, not a duration.
 */
async function settle() {
  await new Promise<void>((r) => setTimeout(r, 0));
  flushSync();
}

function readsWithHandControlledChecks() {
  const pending = new Map<
    string,
    ReturnType<typeof deferred<{ id: string; title: string; hasSubmitted: boolean }>>[]
  >();
  const reads: AttachedFormReads = {
    readSummary: vi.fn((id: string) => {
      const d = deferred<{ id: string; title: string; hasSubmitted: boolean }>();
      pending.set(id, [...(pending.get(id) ?? []), d]);
      return d.promise;
    }),
  };
  const answerAll = (id: string) => {
    for (const d of pending.get(id) ?? [])
      d.resolve({ id, title: `form ${id}`, hasSubmitted: false });
  };
  return { reads, answerAll };
}

describe('attachedFormsLoader', () => {
  it('two forms answering one after the other are each asked and drawn once', async () => {
    const { reads, answerAll } = readsWithHandControlledChecks();
    const sources = $state<AttachedFormSource[]>([
      { id: 'A', title: 'a' },
      { id: 'B', title: 'b' },
    ]);
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => sources, reads);
    });
    flushSync();
    await settle();

    answerAll('A');
    await settle();
    answerAll('B');
    await settle();

    expect(reads.readSummary).toHaveBeenCalledTimes(2);
    expect(loader.infos.map((fi) => fi.id)).toEqual(['A', 'B']);
    cleanup();
  });

  it('the card handed a new copy of the post while a read is out does not ask again', async () => {
    const { reads, answerAll } = readsWithHandControlledChecks();
    let sources = $state<AttachedFormSource[]>([{ id: 'A' }]);
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => sources, reads);
    });
    flushSync();
    await settle();
    // The server's copy replaces the painted one: same form, a new array.
    sources = [{ id: 'A' }];
    flushSync();
    await settle();
    answerAll('A');
    await settle();

    expect(reads.readSummary).toHaveBeenCalledTimes(1);
    expect(loader.infos.map((fi) => fi.id)).toEqual(['A']);
    cleanup();
  });

  it('draws the forms in the order the post names them, whichever answers first', async () => {
    const { reads, answerAll } = readsWithHandControlledChecks();
    const sources = $state<AttachedFormSource[]>([
      { id: 'A', title: 'a' },
      { id: 'B', title: 'b' },
    ]);
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => sources, reads);
    });
    flushSync();
    await settle();
    answerAll('B');
    await settle();
    expect(loader.infos.map((fi) => fi.id)).toEqual(['B']);
    answerAll('A');
    await settle();
    expect(loader.infos.map((fi) => fi.id)).toEqual(['A', 'B']);
    cleanup();
  });
});

describe('attachedFormsLoader - an unknown state is not an answer', () => {
  it('a read that got no answer draws the card with submitted=null, never false', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads: AttachedFormReads = {
      readSummary: vi.fn(async () => {
        throw new Error('no response after 20000 ms');
      }),
    };
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => [{ id: 'A', title: 'a' }], reads);
    });
    flushSync();
    await settle();
    expect(loader.infos).toEqual([{ id: 'A', title: 'a', submitted: null }]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('state unknown'), expect.anything());
    cleanup();
    warn.mockRestore();
  });

  it('a form the server answered but left out is not drawn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads: AttachedFormReads = { readSummary: vi.fn(async () => null) };
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => [{ id: 'A', title: 'a' }], reads);
    });
    flushSync();
    await settle();
    expect(loader.infos).toEqual([]);
    cleanup();
    warn.mockRestore();
  });
});

describe('attachedFormsLoader sources', () => {
  it('builds the source list once per change, not once per reader of it', async () => {
    const { reads } = readsWithHandControlledChecks();
    const post = $state({ forms: [{ id: 'A', title: 'a' }] });
    const build = vi.fn(() => post.forms.map((f) => ({ id: f.id, title: f.title })));
    const cleanup = $effect.root(() => {
      const loader = attachedFormsLoader(build, reads);
      void loader.infos;
    });
    await settle();
    expect(build).toHaveBeenCalledTimes(1);
    cleanup();
  });
});

describe('attachedFormSources', () => {
  it('a post naming one form twice yields it once, and says so', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const sources = attachedFormSources({
      id: 'p1',
      forms: [
        { id: 'A', title: 'a' },
        { id: 'A', title: 'a' },
      ],
    } as never);
    expect(sources.map((s) => s.id)).toEqual(['A']);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('reads the opening date even when the post already names the title', async () => {
    const future = new Date(Date.now() + 86_400_000).toISOString();
    const reads: AttachedFormReads = {
      readSummary: vi.fn(async (id: string) => ({
        id,
        title: 'server title',
        opensAt: future,
        hasSubmitted: false,
      })),
    };
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => [{ id: 'A', title: 'post title' }], reads);
    });
    flushSync();
    await settle();
    expect(loader.infos).toEqual([
      { id: 'A', title: 'post title', submitted: false, opensAt: future },
    ]);
    cleanup();
  });

  it('says it ONCE per post however often the list is rebuilt, and once per post id', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dup = (id: string) =>
      ({ id, forms: [{ id: 'A' }, { id: 'A' }] }) as unknown as Parameters<
        typeof attachedFormSources
      >[0];
    for (let i = 0; i < 3; i++) attachedFormSources(dup('warn-once-1'));
    expect(warn).toHaveBeenCalledTimes(1);
    attachedFormSources(dup('warn-once-2'));
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('reads the legacy single attachedFormId only when the post has no forms list', () => {
    expect(attachedFormSources({ id: 'p', attachedFormId: 'L' } as never)).toEqual([{ id: 'L' }]);
    expect(
      attachedFormSources({
        id: 'p',
        forms: [{ id: 'A', title: 'a' }],
        attachedFormId: 'L',
      } as never)
    ).toEqual([{ id: 'A', title: 'a' }]);
  });
});

describe('attachedFormsLoader - a read the session ending cancelled', () => {
  async function loadWith(sources: AttachedFormSource[]) {
    const reads: AttachedFormReads = {
      readSummary: vi.fn(() => Promise.reject(new SessionExpiredError())),
    };
    let loader!: ReturnType<typeof attachedFormsLoader>;
    const cleanup = $effect.root(() => {
      loader = attachedFormsLoader(() => sources, reads);
    });
    flushSync();
    await settle();
    return { loader, cleanup };
  }

  it('draws a titled card with its state unknown and accuses nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const { loader, cleanup } = await loadWith([{ id: 'A', title: 'a' }]);
    expect(loader.infos).toEqual([{ id: 'A', title: 'a', submitted: null }]);
    expect(error).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('the session ended'));
    cleanup();
    vi.restoreAllMocks();
  });

  it('leaves an untitled card as a placeholder and accuses nothing', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'log').mockImplementation(() => {});
    const { loader, cleanup } = await loadWith([{ id: 'A' }]);
    expect(loader.infos).toEqual([]);
    expect(error).not.toHaveBeenCalled();
    cleanup();
    vi.restoreAllMocks();
  });
});

describe('an untitled card whose read got no answer', () => {
  it('is a transport failure said at warn, never at error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads: AttachedFormReads = {
      readSummary: vi.fn(() => Promise.reject(new TransportFailureError('reset'))),
    };
    const cleanup = $effect.root(() => {
      attachedFormsLoader(() => [{ id: 'T' }], reads);
    });
    flushSync();
    await settle();
    cleanup();
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('could not be read - left as a placeholder'),
      expect.any(TransportFailureError)
    );
    vi.restoreAllMocks();
  });

  it('a failure that is not a transport one still says error', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const reads: AttachedFormReads = {
      readSummary: vi.fn(() => Promise.reject(new Error('form summaries: HTTP 500'))),
    };
    const cleanup = $effect.root(() => {
      attachedFormsLoader(() => [{ id: 'E' }], reads);
    });
    flushSync();
    await settle();
    cleanup();
    expect(error).toHaveBeenCalledTimes(1);
    vi.restoreAllMocks();
  });
});

describe('a form the reader cannot read', () => {
  it('is said ONCE per form id for the whole session, however often the card re-reads it', async () => {
    resetUnreadableFormWarningsForTest();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reads: AttachedFormReads = { readSummary: vi.fn(async () => null) };
    const sources = $state<AttachedFormSource[]>([{ id: 'hidden-1', title: 'h' }]);
    for (let card = 0; card < 3; card++) {
      const cleanup = $effect.root(() => {
        attachedFormsLoader(() => sources, reads);
      });
      flushSync();
      await settle();
      cleanup();
    }
    const said = warn.mock.calls.filter((c) =>
      String(c[0]).includes('not readable by this reader')
    );
    expect(said).toHaveLength(1);
    expect(String(said[0][0])).toContain('hidden-1');
    warn.mockRestore();
  });
});
