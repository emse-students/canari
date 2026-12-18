/**
 * WHO HOLDS THE GATEWAY SOCKET DECIDES HOW ITS SIGNALS REACH THE TABS (`tabSignalRelay.ts`): the leader
 * tab repeats them on a BroadcastChannel in the tab model (`tabSignalRelay.test.ts`, unchanged), and the
 * browser-wide worker hands them to every attached tab over its ports. These tests drive the second
 * transport; the module's transport is process-global, so each test restores the default.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/Log', () => ({ Log: { d: vi.fn(), i: vi.fn(), w: vi.fn() } }));

import { Log } from '$lib/utils/Log';
import { onGameSignal, publishGameSignal } from '$lib/canaquiz/gameSignal';
import { onGatewayOpen, publishGatewayOpen } from './gatewayLink';
import { MlsHostConnection } from './mlsHost/mlsHostConnection';
import { MlsHostCore } from './mlsHost/mlsHostCore';
import {
  MLS_HOST_CHANNEL,
  type HostChannel,
  type HostPort,
  type MlsHostSignal,
} from './mlsHost/mlsHostProtocol';
import { portSignalTransport, setTabSignalTransport } from './tabSignalRelay';
import {
  FakeBroadcastChannel,
  actAs,
  fakeLockManager,
  settle,
} from './tabLeaderDocuments.test-helper';

/** A tab-side channel that would hear the leader-tab relay, to prove the worker model leaves it silent. */
const bystander = new BroadcastChannel('canari-tab-signals');
const onChannel: unknown[] = [];
bystander.onmessage = (e: MessageEvent) => onChannel.push(e.data);

afterEach(() => {
  setTabSignalTransport(null);
  onChannel.length = 0;
  FakeBroadcastChannel.reset();
});

describe('the worker model: the worker holds the socket, every tab receives', () => {
  it('a signal the worker-held socket receives reaches each attached tab over its port, and the tab channel stays silent', async () => {
    const browser = fakeLockManager();
    const WORKER = 900;
    const core = actAs(
      WORKER,
      () =>
        new MlsHostCore({
          locks: browser.locks,
          log: () => undefined,
          workerId: 'w',
          build: '1.9.1',
          accountKey: 'a',
          channel: new FakeBroadcastChannel(MLS_HOST_CHANNEL) as unknown as HostChannel,
          readServedBuild: async () => null,
        })
    );
    void actAs(WORKER, () => core.start());
    const tabs: MlsHostConnection[] = [];
    for (const doc of [1, 2]) {
      const ends: { host: HostPort | null; tab: HostPort | null } = { host: null, tab: null };
      const make = (to: 'host' | 'tab', d: number): HostPort => ({
        onmessage: null,
        postMessage: (data: unknown) =>
          queueMicrotask(() => actAs(d, () => ends[to]?.onmessage?.({ data } as MessageEvent))),
      });
      ends.tab = make('host', WORKER);
      ends.host = make('tab', doc);
      actAs(WORKER, () => core.connect(ends.host!));
      const connection = actAs(
        doc,
        () =>
          new MlsHostConnection({
            port: ends.tab!,
            locks: browser.locks,
            log: () => undefined,
            tabId: `t${doc}`,
            build: '1.9.1',
            accountKey: 'a',
          })
      );
      void actAs(doc, () => connection.open());
      tabs.push(connection);
    }
    for (let i = 0; i < 6; i++) await settle();

    // The worker's wiring (`mlsHost.sharedworker.ts`): the module's transport sends over the ports.
    setTabSignalTransport({
      send: (signal) => core.broadcastSignal(signal),
      listen: () => undefined,
    });
    const heard: MlsHostSignal[][] = [[], []];
    tabs.forEach((t, i) => t.onSignal((s) => heard[i].push(s)));

    // What the worker's service does when its socket opens and a live game frame arrives.
    publishGatewayOpen();
    publishGameSignal({ gameId: 'g1', event: 'question.opened', index: 2 });
    for (let i = 0; i < 4; i++) await settle();

    const expected = [
      { kind: 'gateway-open', data: undefined },
      { kind: 'canaquiz-game', data: { gameId: 'g1', event: 'question.opened', index: 2 } },
    ];
    expect(heard[0]).toEqual(expected);
    expect(heard[1]).toEqual(expected);
    // The relay is unnecessary here: nothing went over the tabs' channel.
    await new Promise((r) => setTimeout(r, 0));
    expect(onChannel).toEqual([]);
  });
});

describe('the worker model: a tab holds no socket, it listens to its connection', () => {
  it("delivers the worker's signals to the tab's screens, with no BroadcastChannel in the path", async () => {
    let push!: (signal: MlsHostSignal) => void;
    setTabSignalTransport(
      portSignalTransport({
        onSignal: (listener) => {
          push = listener;
          return () => undefined;
        },
      })
    );
    const open = vi.fn();
    const game = vi.fn();
    const stops = [onGatewayOpen(open), onGameSignal(game)];
    push({ kind: 'gateway-open' });
    push({ kind: 'canaquiz-game', data: { gameId: 'g1', event: 'player.joined' } });
    expect(open).toHaveBeenCalledTimes(1);
    expect(game).toHaveBeenCalledWith({ gameId: 'g1', event: 'player.joined', index: undefined });
    stops.forEach((stop) => stop());
    expect(onChannel).toEqual([]);
  });

  it('a tab that publishes is accused at warn, never silently dropped, and relays nothing', async () => {
    setTabSignalTransport(portSignalTransport({ onSignal: () => () => undefined }));
    const open = vi.fn();
    const stop = onGatewayOpen(open);
    publishGatewayOpen();
    // Delivered to this tab's own screens, as always; but not repeated: this tab holds no socket.
    expect(open).toHaveBeenCalledTimes(1);
    expect(Log.w).toHaveBeenCalledWith('TAB', expect.stringContaining('holds no socket'));
    await new Promise((r) => setTimeout(r, 0));
    expect(onChannel).toEqual([]);
    stop();
  });

  it('handlers registered before the transport was chosen still hear it, and are told ONCE that an open may have been missed (B8)', () => {
    const open = vi.fn();
    const stop = onGatewayOpen(open);
    let push!: (signal: MlsHostSignal) => void;
    setTabSignalTransport(
      portSignalTransport({
        onSignal: (listener) => {
          push = listener;
          return () => undefined;
        },
      })
    );
    // The synthetic open of the install: the worker's real one may have come before the listening.
    expect(open).toHaveBeenCalledTimes(1);
    push({ kind: 'gateway-open' });
    expect(open).toHaveBeenCalledTimes(2);
    stop();
  });

  it('a screen mounted AFTER the install is not told: it refetches at its own mount', () => {
    setTabSignalTransport(portSignalTransport({ onSignal: () => () => undefined }));
    const open = vi.fn();
    const stop = onGatewayOpen(open);
    expect(open).not.toHaveBeenCalled();
    stop();
  });

  it('installing another transport stops the previous one: no signal is delivered twice', async () => {
    const open = vi.fn();
    const stop = onGatewayOpen(open);
    let pushA!: (signal: MlsHostSignal) => void;
    setTabSignalTransport(
      portSignalTransport({
        onSignal: (listener) => {
          pushA = listener;
          return () => {
            pushA = () => undefined;
          };
        },
      })
    );
    let pushB!: (signal: MlsHostSignal) => void;
    setTabSignalTransport(
      portSignalTransport({
        onSignal: (listener) => {
          pushB = listener;
          return () => undefined;
        },
      })
    );
    open.mockClear();
    pushA({ kind: 'gateway-open' });
    expect(open).not.toHaveBeenCalled();
    pushB({ kind: 'gateway-open' });
    expect(open).toHaveBeenCalledTimes(1);
    // And the default channel no longer feeds this tab.
    bystander.postMessage({ kind: 'gateway-open' });
    const other = new BroadcastChannel('canari-tab-signals');
    other.postMessage({ kind: 'gateway-open' });
    await new Promise((r) => setTimeout(r, 0));
    expect(open).toHaveBeenCalledTimes(1);
    other.close();
    stop();
  });
});
