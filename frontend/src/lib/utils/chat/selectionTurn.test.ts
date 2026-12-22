// @vitest-environment happy-dom
/**
 * The turn a flow selects through, and the one function that notes a gesture of the reader: only a
 * NEWER gesture makes a flow give up - a gesture, a published landing - and nothing else does.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { notifNav } from '$lib/stores/notifNav.svelte';
import { noteReaderGesture } from './readerGesture';
import { PENDING_CONTACT_KEY, PENDING_DIRECT_PEER_KEY } from './selectionAcrossReload';
import { advanceSelectionTurn, captureSelectionTurn } from './selectionTurn';

beforeEach(() => {
  sessionStorage.clear();
  notifNav.clear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('a selection turn', () => {
  it('selects when no gesture came since its capture', () => {
    const select = vi.fn();
    expect(captureSelectionTurn().select('g-1', 'group-create', select)).toBe(true);
    expect(select).toHaveBeenCalledTimes(1);
  });

  it('gives up after a newer gesture, and says so at debug naming its cause', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const turn = captureSelectionTurn();
    advanceSelectionTurn('gesture');
    const select = vi.fn();
    expect(turn.select('g-1', 'channel-autoselect', select)).toBe(false);
    expect(select).not.toHaveBeenCalled();
    expect(String(debug.mock.calls[0][0])).toContain('from=channel-autoselect');
    expect(String(debug.mock.calls[0][0])).toContain('newer gesture');
  });

  it('names a landing as the cause when a landing is what moved the turn on', () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const turn = captureSelectionTurn();
    notifNav.navigate('g-2', 'deep-link');
    expect(turn.select('g-1', 'tap', () => {})).toBe(false);
    expect(String(debug.mock.calls.at(-1)?.[0])).toContain('newer landing');
  });

  it('keeps its right after its own selection: a completion notes no gesture', () => {
    const turn = captureSelectionTurn();
    expect(turn.select('g-1', 'group-create', () => {})).toBe(true);
    expect(turn.select('g-1', 'group-create', () => {})).toBe(true);
  });

  it('gives up after a landing is published', () => {
    const turn = captureSelectionTurn();
    notifNav.navigate('g-2', 'notif-click');
    expect(turn.select('g-1', 'tap', () => {})).toBe(false);
  });
});

describe('noteReaderGesture', () => {
  it('drops the carried conversation and the DM ask, and makes an older flow give up', () => {
    const older = captureSelectionTurn();
    sessionStorage.setItem(
      PENDING_CONTACT_KEY,
      JSON.stringify({ kind: 'open', key: 'k', load: null })
    );
    sessionStorage.setItem(PENDING_DIRECT_PEER_KEY, JSON.stringify({ owner: 'me', peer: 'p' }));
    const turn = noteReaderGesture({ label: 'a new group', from: 'group-create' });
    expect(sessionStorage.getItem(PENDING_CONTACT_KEY)).toBeNull();
    expect(sessionStorage.getItem(PENDING_DIRECT_PEER_KEY)).toBeNull();
    expect(older.select('g-old', 'tap', () => {})).toBe(false);
    expect(turn.select('g-new', 'group-create', () => {})).toBe(true);
  });

  it('releases an older pending landing when asked, and leaves it otherwise', () => {
    notifNav.navigate('g-landing', 'notif-click');
    noteReaderGesture({ label: 'g-tapped...', from: 'tap' });
    expect(notifNav.pending).toBe('g-landing');
    noteReaderGesture({ label: 'g-mini...', from: 'pending-open', releaseLanding: true });
    expect(notifNav.pending).toBeNull();
  });
});
