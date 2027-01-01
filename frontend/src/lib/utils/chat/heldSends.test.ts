/**
 * F1 - A TEXT HELD DURING A LOCAL PREVIEW GOES TO THE CONVERSATION IT WAS WRITTEN IN, WHATEVER IS SELECTED.
 *
 * The ordinary send path sends to whatever is selected when it runs, so a held send is released INTO
 * its own target (principle 2: never lost, never misdirected). These pin the queue's rules: typed
 * order, one release at a time, counted until settled, and what a drop reports.
 */
import { createHeldSendQueue, type HeldSend } from './heldSends';

/** A hold that records when it ran. */
function held(what: string, over: Partial<HeldSend> = {}): HeldSend {
  return { what, target: 'g1', run: () => {}, ...over };
}

/** A promise and the function that ends it. */
function gate() {
  let open: () => void = () => {};
  const closed = new Promise<void>((r) => (open = r));
  return { closed, open };
}

describe('the held-send queue', () => {
  it('sends every hold, in order, each into ITS OWN target', async () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    for (const [what, target] of [
      ['a', 'g1'],
      ['b', 'g2'],
      ['c', 'g1'],
    ]) {
      q.hold(held(what, { target, run: (t) => void ran.push(`${what}>${t}`) }));
    }
    const { sent } = await q.release().done;
    expect(ran).toEqual(['a>g1', 'b>g2', 'c>g1']);
    expect(sent.map((h) => h.what)).toEqual(['a', 'b', 'c']);
    expect(q.size).toBe(0);
  });

  it('settles each hold before the next starts, and counts what is unsettled', async () => {
    const q = createHeldSendQueue();
    const first = gate();
    const ran: string[] = [];
    const sizes: number[] = [];
    q.hold(held('a', { run: () => first.closed }));
    q.hold(held('b', { target: 'g2', run: () => void ran.push('b') }));
    const released = q.release({ onSettled: () => sizes.push(q.size) }).done;
    await Promise.resolve();
    await Promise.resolve();
    expect(ran, 'b overtook a').toEqual([]);
    expect([q.size, q.waiting, q.targets()]).toEqual([2, 1, ['g1', 'g2']]);
    first.open();
    await released;
    expect(ran).toEqual(['b']);
    expect(sizes).toEqual([1, 0]);
  });

  it('a second release joins the running one: a hold is never run twice, nor out of order', async () => {
    const q = createHeldSendQueue();
    const first = gate();
    const ran: string[] = [];
    q.hold(held('a', { run: () => (ran.push('a'), first.closed) }));
    const one = q.release();
    await Promise.resolve();
    await Promise.resolve();
    q.hold(held('b', { run: () => void ran.push('b') }));
    const two = q.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(ran, 'the second release overlapped the first').toEqual(['a']);
    // Only the first call started it: a joiner must not report the result a second time.
    expect([one.started, two.started]).toEqual([true, false]);
    expect(two.done).toBe(one.done);
    first.open();
    await one.done;
    expect(ran).toEqual(['a', 'b']);
    // The next hold gets a release of its own.
    q.hold(held('c', { run: () => void ran.push('c') }));
    await q.release().done;
    expect(ran).toEqual(['a', 'b', 'c']);
  });

  it('a hold that throws is reported and the rest still go', async () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    const errors: string[] = [];
    q.hold(
      held('bad', {
        run: () => {
          throw new Error('boom');
        },
      })
    );
    q.hold(held('good', { run: () => void ran.push('good') }));
    await q.release({ onError: (h) => errors.push(h.what) }).done;
    expect(errors).toEqual(['bad']);
    expect(ran).toEqual(['good']);
  });

  it('keeps a hold counted while `keepCounted` is unsettled, without holding the next back', async () => {
    const q = createHeldSendQueue();
    const done = gate();
    const ran: string[] = [];
    q.hold(held('a', { run: (_t, keep) => keep?.(done.closed) }));
    q.hold(held('b', { run: () => void ran.push('b') }));
    await q.release().done;
    expect(ran).toEqual(['b']);
    expect(q.size).toBe(1);
    done.open();
    await vi.waitFor(() => expect(q.size).toBe(0));
  });

  it('a drop reports and discards only what had not started, and it never runs', async () => {
    const q = createHeldSendQueue();
    const staging = gate();
    const ran: string[] = [];
    const discarded: string[] = [];
    const discard = (what: string) => () => void discarded.push(what);
    q.hold(held('running', { run: () => staging.closed, discard: discard('running') }));
    q.hold(held('behind', { run: () => void ran.push('behind'), discard: discard('behind') }));
    const released = q.release().done;
    await Promise.resolve();
    await Promise.resolve();
    expect(q.drop().map((h) => h.what)).toEqual(['behind']);
    staging.open();
    await released;
    expect(discarded).toEqual(['behind']);
    expect(ran).toEqual([]);
    expect(q.size).toBe(0);
  });

  it('drops, unrun, a hold whose session ended during the release, and reports it', async () => {
    const q = createHeldSendQueue();
    let signedIn = true;
    const ran: string[] = [];
    const discarded: string[] = [];
    const own = (what: string, run: () => void) =>
      held(what, {
        run,
        stillCurrent: () => signedIn,
        discard: () => void discarded.push(what),
      });
    q.hold(own('first', () => void (ran.push('first'), (signedIn = false))));
    q.hold(own('second', () => void ran.push('second')));
    const { sent, expired } = await q.release().done;
    expect(ran).toEqual(['first']);
    expect(sent.map((h) => h.what)).toEqual(['first']);
    expect(expired.map((h) => h.what)).toEqual(['second']);
    expect(discarded).toEqual(['second']);
  });
});
