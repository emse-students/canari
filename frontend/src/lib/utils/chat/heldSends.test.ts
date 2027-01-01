/**
 * F1 - A SEND HELD DURING A LOCAL PREVIEW GOES TO THE CONVERSATION IT WAS WRITTEN IN, WHATEVER IS SELECTED.
 *
 * The ordinary send path sends to whatever is selected when it runs, so a held send is released INTO
 * its own target (principle 2: never lost, never misdirected). These pin the queue's two rules:
 * release runs everything, in order, each with its own target; drop runs nothing and returns
 * everything, so the caller can say what was lost.
 */
import { createHeldSendQueue } from './heldSends';

describe('the held-send queue', () => {
  it('sends every hold, in order, each into ITS OWN target', async () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    q.hold({ what: 'a', target: 'g1', lane: 'prep', run: (t) => void ran.push(`a>${t}`) });
    q.hold({ what: 'b', target: 'g2', lane: 'prep', run: (t) => void ran.push(`b>${t}`) });
    q.hold({ what: 'c', target: 'g1', lane: 'prep', run: (t) => void ran.push(`c>${t}`) });
    const { sent } = await q.release();
    expect(ran).toEqual(['a>g1', 'b>g2', 'c>g1']);
    expect(sent.map((h) => h.what)).toEqual(['a', 'b', 'c']);
    expect(q.size).toBe(0);
  });

  it('drops without sending and returns what it held', () => {
    const q = createHeldSendQueue();
    const run = vi.fn();
    q.hold({ what: 'a', target: 'g1', lane: 'prep', run });
    expect(q.drop().map((h) => h.what)).toEqual(['a']);
    expect(run).not.toHaveBeenCalled();
    expect(q.size).toBe(0);
  });

  it('settles each preparation before the next starts, in the order they were held', async () => {
    const q = createHeldSendQueue();
    const order: string[] = [];
    let finishStaging: () => void = () => {};
    const stagingDone = new Promise<void>((r) => (finishStaging = r));
    q.hold({
      what: 'files',
      target: 'g1',
      lane: 'prep',
      run: async () => {
        order.push('files start');
        await stagingDone;
        order.push('files staged');
      },
    });
    q.hold({ what: 'voice', target: 'g1', lane: 'prep', run: () => void order.push('voice sent') });
    const released = q.release();
    // The voice note must still be waiting while the files are not staged.
    await Promise.resolve();
    expect(order).toEqual(['files start']);
    finishStaging();
    await released;
    expect(order).toEqual(['files start', 'files staged', 'voice sent']);
  });

  it('a hold that throws is reported and the rest still go', async () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    const errors: string[] = [];
    q.hold({
      what: 'bad',
      target: 'g1',
      lane: 'prep',
      run: () => {
        throw new Error('boom');
      },
    });
    q.hold({ what: 'good', target: 'g1', lane: 'prep', run: () => void ran.push('good') });
    await q.release({ onError: (h) => errors.push(h.what) });
    expect(errors).toEqual(['bad']);
    expect(ran).toEqual(['good']);
  });

  it('releases what a send owns only when it is NOT run - dropped - and never when it is sent', async () => {
    const q = createHeldSendQueue();
    const discarded: string[] = [];
    const held = (what: string, target: string) => ({
      what,
      target,
      lane: 'prep' as const,
      run: () => {},
      discard: () => discarded.push(what),
    });
    q.hold(held('sent', 'g1'));
    q.hold(held('elsewhere', 'g2'));
    await q.release();
    expect(discarded).toEqual([]);
    q.hold(held('dropped', 'g1'));
    q.drop();
    expect(discarded).toEqual(['dropped']);
  });

  it('drops, unrun, a hold whose session ended during the release, and reports it', async () => {
    const q = createHeldSendQueue();
    let signedIn = true;
    const ran: string[] = [];
    const discarded: string[] = [];
    const held = (what: string, run: () => void) => ({
      what,
      target: 'g1',
      lane: 'prep' as const,
      run,
      stillCurrent: () => signedIn,
      discard: () => discarded.push(what),
    });
    q.hold(held('first', () => void (ran.push('first'), (signedIn = false))));
    q.hold(held('second', () => void ran.push('second')));
    const { sent, expired } = await q.release();
    expect(ran).toEqual(['first']);
    expect(sent.map((h) => h.what)).toEqual(['first']);
    expect(expired.map((h) => h.what)).toEqual(['second']);
    expect(discarded).toEqual(['second']);
  });

  it('names the target of each waiting send', () => {
    const q = createHeldSendQueue();
    q.hold({ what: 'a', target: 'g1', lane: 'prep', run: () => {} });
    q.hold({ what: 'b', target: null, lane: 'prep', run: () => {} });
    expect(q.targets()).toEqual(['g1', null]);
  });

  it('a text never waits for a preparation, and what is unsettled stays counted', async () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    const sizes: number[] = [];
    const hang = () => new Promise<void>(() => {});
    q.hold({ what: 'video', target: 'g1', lane: 'prep', run: hang });
    q.hold({ what: 't1', target: 'g1', lane: 'text', run: () => void ran.push('t1') });
    q.hold({ what: 't2', target: 'g2', lane: 'text', run: () => void ran.push('t2') });
    void q.release({ onSettled: () => sizes.push(q.size) });
    await vi.waitFor(() => expect(ran).toEqual(['t1', 't2']));
    await vi.waitFor(() => expect(sizes).toEqual([2, 1]));
    expect(q.targets()).toEqual(['g1']);
    expect(q.waiting, 'a running hold would be released twice').toBe(0);
  });

  it('keeps a hold counted while `keepCounted` is unsettled, without holding its lane', async () => {
    const q = createHeldSendQueue();
    let finish: () => void = () => {};
    const done = new Promise<void>((r) => (finish = r));
    const ran: string[] = [];
    q.hold({ what: 't1', target: 'g1', lane: 'text', run: (_t, keep) => keep?.(done) });
    q.hold({ what: 't2', target: 'g1', lane: 'text', run: () => void ran.push('t2') });
    await q.release();
    expect(ran).toEqual(['t2']);
    expect(q.size).toBe(1);
    finish();
    await vi.waitFor(() => expect(q.size).toBe(0));
  });

  it('a drop mid-release returns every unsettled hold and discards only the unstarted', async () => {
    const q = createHeldSendQueue();
    const discarded: string[] = [];
    const ran: string[] = [];
    let finish: () => void = () => {};
    const staging = new Promise<void>((r) => (finish = r));
    const held = (what: string, run: () => void | Promise<void>) => ({
      what,
      target: 'g1',
      lane: 'prep' as const,
      run,
      discard: () => discarded.push(what),
    });
    q.hold(held('running', () => staging));
    q.hold(held('behind', () => void ran.push('behind')));
    const released = q.release();
    await Promise.resolve();
    expect(q.drop().map((h) => h.what)).toEqual(['running', 'behind']);
    finish();
    await released;
    expect(discarded).toEqual(['behind']);
    expect(ran, 'a dropped hold ran after the drop').toEqual([]);
  });
});
