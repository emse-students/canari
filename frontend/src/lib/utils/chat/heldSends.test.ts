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
  it('sends every hold, in order, each into ITS OWN target', () => {
    const q = createHeldSendQueue();
    const ran: string[] = [];
    q.hold({ what: 'a', target: 'g1', run: (t) => ran.push(`a>${t}`) });
    q.hold({ what: 'b', target: 'g2', run: (t) => ran.push(`b>${t}`) });
    q.hold({ what: 'c', target: 'g1', run: (t) => ran.push(`c>${t}`) });
    const { sent } = q.release();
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

  it('releases what a send owns only when it is NOT run - dropped - and never when it is sent', () => {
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
    q.release();
    expect(discarded).toEqual([]);
    q.hold(held('dropped', 'g1'));
    q.drop();
    expect(discarded).toEqual(['dropped']);
  });
});
