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
    q.hold({ what: 'a', target: 'g1', run: (t) => void ran.push(`a>${t}`) });
    q.hold({ what: 'b', target: 'g2', run: (t) => void ran.push(`b>${t}`) });
    q.hold({ what: 'c', target: 'g1', run: (t) => void ran.push(`c>${t}`) });
    const { sent } = await q.release();
    expect(ran).toEqual(['a>g1', 'b>g2', 'c>g1']);
    expect(sent.map((h) => h.what)).toEqual(['a', 'b', 'c']);
    expect(q.size).toBe(0);
  });

  it('drops without sending and returns what it held', () => {
    const q = createHeldSendQueue();
    const run = vi.fn();
    q.hold({ what: 'a', target: 'g1', run });
    expect(q.drop().map((h) => h.what)).toEqual(['a']);
    expect(run).not.toHaveBeenCalled();
    expect(q.size).toBe(0);
  });

  it('settles each hold before the next starts, so a text never overtakes the files before it', async () => {
    const q = createHeldSendQueue();
    const order: string[] = [];
    let finishStaging: () => void = () => {};
    const stagingDone = new Promise<void>((r) => (finishStaging = r));
    q.hold({
      what: 'files',
      target: 'g1',
      run: async () => {
        order.push('files start');
        await stagingDone;
        order.push('files staged');
      },
    });
    q.hold({ what: 'text', target: 'g1', run: () => void order.push('text sent') });
    const released = q.release();
    // The text must still be waiting while the files are not staged.
    await Promise.resolve();
    expect(order).toEqual(['files start']);
    finishStaging();
    await released;
    expect(order).toEqual(['files start', 'files staged', 'text sent']);
  });

  it('a hold that throws is reported and the rest still go', async () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    const errors: string[] = [];
    q.hold({
      what: 'bad',
      target: 'g1',
      run: () => {
        throw new Error('boom');
      },
    });
    q.hold({ what: 'good', target: 'g1', run: () => void ran.push('good') });
    await q.release((h) => errors.push(h.what));
    expect(errors).toEqual(['bad']);
    expect(ran).toEqual(['good']);
  });

  it('releases what a send owns only when it is NOT run - dropped - and never when it is sent', async () => {
    const q = createHeldSendQueue();
    const discarded: string[] = [];
    const held = (what: string, target: string) => ({
      what,
      target,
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
    q.hold({ what: 'a', target: 'g1', run: () => {} });
    q.hold({ what: 'b', target: null, run: () => {} });
    expect(q.targets()).toEqual(['g1', null]);
  });
});
